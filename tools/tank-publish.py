#!/usr/bin/env python3
"""Publish a pinned tank strategy after verifying the ranked baseline."""

import argparse
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import uuid

from tank_agx import BASE, COMPETITION, DATA, REPO, RULES, agx_client, read_json, read_key, request, retry_after

POLICY = "agents/tank/agent.js"
TRANSIENT = {429, 502, 503, 504}


def output(**info):
    print(json.dumps(info, ensure_ascii=False), flush=True)


def source_digest(data):
    return hashlib.sha256(data).hexdigest()


def git(*args):
    return subprocess.check_output(["git", "-C", str(REPO), *args])


def load_reporter():
    spec = importlib.util.spec_from_file_location("tank_report_for_publish", REPO / "tools/tank-report.py")
    reporter = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reporter)
    return reporter


def verified_local_samples(eligible, digest):
    # Retain the reporter's complete checksum, metadata and final-replay
    # validation. Unrelated historical games cannot qualify for this API
    # snapshot and need not be parsed during a bounded release operation.
    reporter = load_reporter()
    expected = {f"{job}-seat-{seat}.jsonl": (job, seat) for job, seat in eligible}
    samples = set()
    for trace in sorted((DATA / "traces").glob("*.jsonl")):
        identity = expected.get(trace.name)
        if identity is None:
            continue
        match = reporter.game_summary(trace)
        if (match["job"], match["seat"]) == identity and match["source_sha256"] == digest:
            samples.add(match["job"])
    return sorted(samples)


class Release:
    def __init__(self):
        self.client = agx_client()
        self.key = read_key()
        self.deadline = time.monotonic() + 180

    def pause(self, delay):
        if time.monotonic() + delay >= self.deadline:
            raise TimeoutError("AGX operation still pending. Retry the same pinned release later.")
        time.sleep(delay)

    def call(self, endpoint, *, auth=True, method="GET", body=None, headers=None, allowed=(200,)):
        token = self.key if auth else None
        for attempt in range(4):
            remaining = self.deadline - time.monotonic()
            if remaining < 1:
                raise TimeoutError("AGX operation still pending. Retry the same pinned release later.")
            try:
                with request(self.client, endpoint, token, method=method, body=body, extra=headers,
                             timeout=min(18, remaining)) as res:
                    status, doc = res.status, read_json(res, token)
                    retry = retry_after(res.headers.get("Retry-After"), min(2 ** attempt, 10))
            except OSError as err:
                if attempt == 3:
                    raise
                output(status="retry_pending", endpoint=endpoint, error_type=type(err).__name__,
                       retry_after_seconds=2 ** attempt)
                self.pause(2 ** attempt)
                continue
            if status in allowed:
                if not isinstance(doc, dict):
                    raise ValueError("Expected an AGX API object")
                return status, doc, retry
            if status not in TRANSIENT or attempt == 3:
                detail = doc.get("detail") if isinstance(doc, dict) else None
                raise RuntimeError(f"AGX HTTP {status} for {endpoint}: {detail if isinstance(detail, str) else ''}")
            output(status="retry_pending", endpoint=endpoint, http_status=status, retry_after_seconds=round(retry, 1),
                   detail=doc.get("detail") if isinstance(doc, dict) else None)
            self.pause(retry)

    def get(self, endpoint, **kwargs):
        return self.call(endpoint, **kwargs)[1]

    def current(self):
        items = self.get("/me/competitions")["items"]
        item = next((row for row in items if row.get("competition", {}).get("id") == COMPETITION), None)
        current = item and item.get("current_version")
        if not current:
            raise ValueError("No current AGX tank version for this account")
        return current

    def frozen_source(self, number):
        doc = self.get(f"/me/competitions/{COMPETITION}/versions/{number}")
        source = doc.get("source")
        if not isinstance(source, str):
            source = (doc.get("version") or {}).get("source")
        if not isinstance(source, str):
            raise ValueError(f"AGX returned no source for version {number}")
        return source.encode("utf-8")

    def rated_samples(self, digest):
        response = self.get(f"/jobs?mine=true&competition_id={COMPETITION}&status=succeeded&limit=24")
        eligible = {(j["id"], p["seat"]) for j in response["items"] if j.get("rated")
                    and j.get("status") == "succeeded" and j.get("competition_id") == COMPETITION
                    for p in j["participants"] if p.get("is_mine")}
        return verified_local_samples(eligible, digest)

    def publish(self, baseline, baseline_digest, source, digest, notes):
        route = f"/competitions/{COMPETITION}/submissions"
        status_route = f"/competitions/{COMPETITION}/submission-check?source_sha256={digest}"
        key = str(uuid.uuid5(uuid.NAMESPACE_URL, f"{BASE}{route}?source_sha256={digest}"))
        body = json.dumps({"source": source.decode("utf-8"), "notes": notes}, ensure_ascii=False).encode("utf-8")
        headers = {"Idempotency-Key": key, "Content-Type": "application/json"}
        while True:
            live = self.current()
            if (live["code_hash_short"] == digest[:12] and
                    self.frozen_source(live["number"]) == source):
                return {"version": live, "already_active": True}
            if live["number"] != baseline or live["code_hash_short"] != baseline_digest[:12]:
                raise RuntimeError("The active AGX version changed while preparing the release")
            status, doc, delay = self.call(route, method="POST", body=body, headers=headers, allowed=(201, 202))
            admission = doc.get("admission") or {}
            if status == 201:
                version, entry = doc.get("version") or {}, doc.get("entry") or {}
                if (version.get("code_hash") != digest or admission.get("status") != "passed"
                        or entry.get("state") != "active" or not entry.get("auto_match")):
                    raise RuntimeError("AGX release receipt does not confirm the requested source and automatic matchmaking")
                return {"version": version, "admission": admission["status"], "auto_match": True,
                        "target_round_start_at": doc.get("target_round_start_at"), "as_of": doc.get("as_of")}
            if admission.get("status_url") != "/api/v1" + status_route or admission.get("source_sha256") != digest:
                raise RuntimeError("Unexpected AGX admission check URL or hash")
            output(status="admission_requested", source_sha256=digest)
            self.pause(delay)
            while True:
                _, result, delay = self.call(status_route)
                state = result.get("status")
                if state == "passed":
                    output(status="admission_passed", source_sha256=digest)
                    self.pause(delay)
                    break
                if state != "checking":
                    raise RuntimeError(f"AGX admission did not pass: {state} {result.get('detail')}")
                self.pause(max(delay, 3))


def record(receipt, digest):
    path = DATA / "runs" / f"tank-release-{digest[:12]}.json"
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.exists():
        return
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=".tank-release-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump(receipt, out, ensure_ascii=False, indent=2)
            out.write("\n")
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate", required=True, help="Git commit containing the candidate strategy")
    parser.add_argument("--baseline-version", required=True, type=int, help="expected active AGX version")
    parser.add_argument("--min-matches", type=int, default=4)
    parser.add_argument("--check", action="store_true", help="check readiness without uploading")
    args = parser.parse_args()
    if not 1 <= args.min_matches <= 24 or args.baseline_version < 1:
        parser.error("expected a positive baseline version and 1–24 matches")

    commit = git("rev-parse", "--verify", "--end-of-options", args.candidate + "^{commit}").decode("ascii").strip()
    source = git("show", f"{commit}:{POLICY}")
    digest = source_digest(source)
    notes = f"{git('show', '-s', '--format=%s', commit).decode('utf-8').strip()} (src {commit[:7]})"
    subprocess.run(["node", "--check"], input=source, check=True)

    release = Release()
    comp = release.get(f"/competitions/{COMPETITION}", auth=False)
    game = release.get("/games/tank", auth=False)
    if (comp.get("status") != "open" or comp.get("paused") is not False or comp.get("game_id") != "tank"
            or comp.get("rules_version") != RULES or game.get("rules_version") != RULES):
        raise RuntimeError("AGX tank competition or game rules do not match the release")
    escaped = json.dumps(source.decode("utf-8"), ensure_ascii=False).encode("utf-8")
    if len(source) > game["limits"]["source_bytes"] or len(escaped) - 2 > game["limits"]["source_escaped_bytes"]:
        raise ValueError("Candidate exceeds the AGX source limit")

    current = release.current()
    if current["code_hash_short"] == digest[:12] and release.frozen_source(current["number"]) == source:
        receipt = {"status": "already_active", "commit": commit, "source_sha256": digest, "version": current}
        if not args.check:
            record(receipt, digest)
        output(**receipt)
        return
    if current["number"] != args.baseline_version:
        raise RuntimeError(f"Expected AGX version {args.baseline_version}, found version {current['number']}")
    baseline_digest = source_digest(release.frozen_source(args.baseline_version))
    if current["code_hash_short"] != baseline_digest[:12]:
        raise RuntimeError("Active AGX version disagrees with its recorded source")
    samples = release.rated_samples(baseline_digest)
    ready = len(samples) >= args.min_matches
    output(status="ready" if ready else "need_samples", commit=commit, source_sha256=digest,
           baseline_version=args.baseline_version, baseline_sha256=baseline_digest,
           required_matches=args.min_matches, verified_jobs=samples, rules_version=RULES)
    if args.check:
        return
    if not ready:
        raise RuntimeError("Insufficient verified ranked matches for the expected baseline")

    result = release.publish(args.baseline_version, baseline_digest, source, digest, notes)
    receipt_status = "already_active" if result.get("already_active") else "published"
    receipt = {"status": receipt_status, "commit": commit, "source_sha256": digest, **result}
    record(receipt, digest)
    final = release.current()
    if final["number"] != result["version"]["number"] or release.frozen_source(final["number"]) != source:
        raise RuntimeError("AGX did not confirm the pinned source as active. Check the saved release receipt.")
    output(**receipt)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, RuntimeError, OSError, subprocess.CalledProcessError) as err:
        sys.exit(str(err))
