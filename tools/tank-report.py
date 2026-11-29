#!/usr/bin/env python3
"""Summarize AGX tank matches by the source hash frozen for our seat."""

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from uuid import UUID

from tank_agx import COMPETITION, DATA, RULES, agx_client, read_key, request, retry_after


def fetch(client, endpoint, token=None, pending=False, media="application/json"):
    for attempt in range(4):
        res = request(client, endpoint, token, media=media)
        if res.status == 200:
            return res
        code = res.status
        delay = retry_after(res.headers.get("Retry-After"), 2 ** attempt)
        res.close()
        transient = code in (429, 502, 503, 504) or (pending and code == 202)
        if not transient or delay > 60 or attempt == 3:
            raise RuntimeError(f"AGX HTTP {code} for {endpoint}" + (f"; retry after {delay:.0f}s" if transient else ""))
        print(json.dumps({"status": "retry_pending", "endpoint": endpoint,
                          "http_status": code, "retry_after_seconds": delay}), file=sys.stderr, flush=True)
        time.sleep(delay)


def download(client, endpoint, destination, token=None):
    if destination.is_file():
        return
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    trace = token is not None
    with fetch(client, endpoint, token, pending=trace, media="application/x-ndjson" if trace else "application/json") as res:
        handle, name = tempfile.mkstemp(dir=destination.parent, prefix=f".{destination.name}.")
        try:
            with os.fdopen(handle, "wb") as out:
                size = 0
                while chunk := res.read(1024 * 1024):
                    size += len(chunk)
                    if size > 160 * 1024 * 1024:
                        raise ValueError("AGX artifact exceeds the local size limit")
                    out.write(chunk)
            if size == 0:
                raise ValueError("Empty AGX artifact")
            os.replace(name, destination)
        finally:
            Path(name).unlink(missing_ok=True)


def synchronize(limit):
    token = read_key()
    client = agx_client()
    query = f"/jobs?mine=true&competition_id={COMPETITION}&status=succeeded&limit={limit}"
    with fetch(client, query, token) as res:
        jobs = json.load(res)["items"]
    for job in jobs:
        if job["competition_id"] != COMPETITION or job["game_id"] != "tank" or not job["rated"] or job["status"] != "succeeded":
            continue
        job_id = str(UUID(job["id"]))
        if job.get("replay_availability") == "archived":
            continue
        seats = [p["seat"] for p in job["participants"] if p.get("is_mine")]
        for seat in seats:
            if not isinstance(seat, int) or not 0 <= seat < 4:
                raise ValueError(f"Unexpected seat in job {job_id}")
            download(client, f"/jobs/{job_id}/training.jsonl?seat={seat}", DATA / "traces" / f"{job_id}-seat-{seat}.jsonl", token)
        if seats:
            download(client, f"/jobs/{job_id}/replay.json", DATA / "replays" / f"{job_id}.json")


def read_trace(path):
    digest = hashlib.sha256()
    count = bytes_read = 0
    seats = set()
    outcome = complete = None
    with path.open("rb") as stream:
        meta = json.loads(stream.readline())
        for raw in stream:
            row = json.loads(raw)
            if complete is not None:
                raise ValueError(f"Unexpected row after completion in {path.name}")
            if "observation" in row:
                digest.update(raw)
                count += 1
                bytes_read += len(raw)
                seats.add(row["seat"])
            elif row.get("type") == "outcome":
                outcome = row
            elif row.get("type") == "export_complete":
                complete = row
            else:
                raise ValueError(f"Unknown training record in {path.name}")
    if (meta.get("schema") != "agent-tournament.training-export.v2" or meta.get("game_id") != "tank"
            or meta.get("rules_version") != RULES or meta.get("observation_semantics") != "recorded_policy_input"
            or len(meta["participants"]) != 1 or seats != {meta["participants"][0]["seat"]}):
        raise ValueError(f"Unexpected metadata for {path.name}")
    if (outcome is None or complete is None or not complete.get("complete") or complete["rows"] != count
            or complete["sha256"] != digest.hexdigest() or complete["raw_bytes"] != bytes_read):
        raise ValueError(f"Incomplete or mismatched training trace: {path.name}")
    return meta, outcome, count


def spawn_guard_ticks(replay, seat):
    frames = {f["source_tick"]: f["state"] for f in replay["streams"]["public_frames"]}
    events = replay["streams"]["public_events"]
    respawns = {r["frame"] for r in events if r["event"]["type"] == "respawn" and r["event"].get("seat") == seat}
    damage_ticks = {r["frame"] for r in events if r["event"]["type"] in ("hit", "shield_block")
                    and r["event"].get("target") == seat}
    covered = set()
    for tick in damage_ticks:
        before = next(t for t in frames[max(0, tick - 1)]["tanks"] if t["seat"] == seat)
        if tick in respawns or before.get("effects", {}).get("spawn_guard", 0) > 0:
            covered.add(tick)
    return covered


def game_summary(trace):
    meta, result, calls = read_trace(trace)
    version = meta["participants"][0]
    seat, job_id = version["seat"], str(UUID(meta["job_id"]))
    path = DATA / "replays" / f"{job_id}.json"
    with path.open(encoding="utf-8") as stream:
        replay = json.load(stream)
    descriptor = replay["descriptor"]
    frames = replay["streams"]["public_frames"]
    if (not replay.get("complete") or descriptor["job_id"] != job_id or descriptor["rules_version"] != RULES
            or not frames[-1]["final"] or frames[-1]["source_tick"] != result["steps"]
            or any(descriptor["result"][k] != result[k] for k in ("ranks", "faults", "steps"))):
        raise ValueError(f"Replay and trace disagree for {job_id}")
    final = next(t for t in frames[-1]["state"]["tanks"] if t["seat"] == seat)
    rejected = Counter()
    pickups, skills = Counter(), Counter()
    shell_hits = hit_events_taken = shield_blocks = shield_absorbed = 0
    active_shield_blocks = active_shield_absorbed = spawn_guard_blocks = spawn_guard_absorbed = 0
    guarded = spawn_guard_ticks(replay, seat)
    shots, terminal = set(), {}
    enemy_hit_shells, self_hit_shells = set(), set()
    eliminated_at = None
    for row in replay["streams"]["public_events"]:
        e = row["event"]
        if e["type"] == "shot" and e.get("seat") == seat:
            shots.add(e["shell_id"])
        elif e["type"] == "hit":
            shell_hits += e.get("shooter") == seat and e.get("source") == "shell"
            hit_events_taken += e.get("target") == seat
            if e.get("source") == "shell" and e.get("id") in shots:
                terminal[e["id"]] = "hit"
                (self_hit_shells if e.get("target") == seat else enemy_hit_shells).add(e["id"])
        elif e["type"] == "blocked" and e["shell_id"] in shots:
            terminal[e["shell_id"]] = "blocked"
        elif e["type"] == "clash":
            for shell_id in e["shell_ids"]:
                if shell_id in shots:
                    terminal[shell_id] = "clash"
        elif e["type"] == "rejected" and e.get("seat") == seat:
            rejected[f"{e['command']}:{e['reason']}"] += 1
        elif e["type"] == "pickup" and e.get("seat") == seat:
            pickups[e["kind"]] += 1
        elif e["type"] == "skill" and e.get("seat") == seat:
            skills[e["kind"]] += 1
        elif e["type"] == "shield_block" and e.get("target") == seat:
            shield_blocks += 1
            shield_absorbed += e["absorbed"]
            if row["frame"] in guarded:
                spawn_guard_blocks += 1
                spawn_guard_absorbed += e["absorbed"]
            else:
                active_shield_blocks += 1
                active_shield_absorbed += e["absorbed"]
        elif e["type"] == "eliminated" and e.get("seat") == seat:
            eliminated_at = row["frame"]
    return {
        "job": job_id, "seat": seat, "source_sha256": version["source_hash"], "rank": result["ranks"][seat] + 1,
        "calls": calls, "faults": result["faults"][seat], "steps": result["steps"], "eliminated_at": eliminated_at,
        **{k: final[k] for k in ("lives", "kills", "stars", "score")},
        "shots": len(shots), "shot_outcomes": dict(sorted(Counter(terminal.get(s, "unresolved") for s in shots).items())),
        "enemy_shell_hits": len(enemy_hit_shells), "self_shell_hits": len(self_hit_shells),
        "shell_hit_events_dealt": shell_hits, "hit_events_taken": hit_events_taken, "rejected": dict(rejected),
        "pickups": dict(sorted(pickups.items())), "skills": dict(sorted(skills.items())),
        "shield_blocks": shield_blocks, "shield_absorbed": shield_absorbed,
        "active_shield_blocks": active_shield_blocks, "active_shield_absorbed": active_shield_absorbed,
        "spawn_guard_blocks": spawn_guard_blocks, "spawn_guard_absorbed": spawn_guard_absorbed,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sync", type=int, default=0, metavar="N", help="fetch up to N recent ranked matches (1–100)")
    args = parser.parse_args()
    if not 0 <= args.sync <= 100:
        parser.error("--sync must be 0–100")
    if args.sync:
        synchronize(args.sync)
    matches = [game_summary(p) for p in sorted((DATA / "traces").glob("*.jsonl"))]
    groups = defaultdict(list)
    for game in matches:
        groups[game["source_sha256"]].append(game)
    totals = {}
    for sha, games in groups.items():
        n = len(games)
        shots = sum(g["shots"] for g in games)
        hits = sum(g["shot_outcomes"].get("hit", 0) for g in games)
        enemy_hits = sum(g["enemy_shell_hits"] for g in games)
        totals[sha] = {
            "matches": n,
            "mean_rank": round(sum(g["rank"] for g in games) / n, 3),
            "mean_score": round(sum(g["score"] for g in games) / n, 3),
            "mean_stars": round(sum(g["stars"] for g in games) / n, 3),
            "mean_kills": round(sum(g["kills"] for g in games) / n, 3),
            "mean_lives": round(sum(g["lives"] for g in games) / n, 3),
            "mean_repair_pickups": round(sum(g["pickups"].get("repair", 0) for g in games) / n, 3),
            "mean_shield_uses": round(sum(g["skills"].get("shield", 0) for g in games) / n, 3),
            "mean_shield_absorbed": round(sum(g["shield_absorbed"] for g in games) / n, 3),
            "mean_active_shield_absorbed": round(sum(g["active_shield_absorbed"] for g in games) / n, 3),
            "mean_spawn_guard_absorbed": round(sum(g["spawn_guard_absorbed"] for g in games) / n, 3),
            "mean_survival_ticks": round(sum(g["eliminated_at"] if g["eliminated_at"] is not None
                                             else g["steps"] for g in games) / n, 3),
            "shots": shots,
            "shell_hits": hits,
            "shell_hit_rate": round(hits / shots, 4) if shots else None,
            "enemy_shell_hits": enemy_hits,
            "self_shell_hits": sum(g["self_shell_hits"] for g in games),
            "enemy_shell_hit_rate": round(enemy_hits / shots, 4) if shots else None,
            "eliminations": sum(g["eliminated_at"] is not None for g in games),
            "faults": sum(g["faults"] for g in games),
            "fire_cooldown_rejections": sum(g["rejected"].get("fire:fire_cooldown", 0) for g in games),
        }
    print(json.dumps({"matches": matches, "by_source": totals}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, RuntimeError, OSError) as err:
        sys.exit(str(err))
