"""Offline CLI checks for saved release receipts and retry recovery."""
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))
SPEC = importlib.util.spec_from_file_location("tank_publisher", TOOLS / "tank-publish.py")
publisher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(publisher)

SOURCE = b"function act(o) { return {commands: [], speech: []}; }\n"
OLD_SOURCE = SOURCE + b"// previous source\n"
DIGEST = hashlib.sha256(SOURCE).hexdigest()
COMMIT = "a" * 40
OLD = {"number": 10, "code_hash_short": hashlib.sha256(OLD_SOURCE).hexdigest()[:12]}
ACTIVE = {"number": 17, "code_hash_short": DIGEST[:12]}


def fake_git(*args):
    if args[0] == "rev-parse":
        return COMMIT.encode()
    if args[0] == "show" and "-s" in args:
        return b"Offline receipt test"
    if args[0] == "show" and args[-1].endswith(":" + publisher.POLICY):
        return SOURCE
    raise AssertionError(args)


def fake_get(endpoint, **kwargs):
    if endpoint == f"/competitions/{publisher.COMPETITION}":
        return {"status": "open", "paused": False, "game_id": "tank",
                "rules_version": publisher.RULES}
    if endpoint == "/games/tank":
        return {"rules_version": publisher.RULES,
                "limits": {"source_bytes": 4 * 1024 * 1024,
                           "source_escaped_bytes": 16 * 1024 * 1024}}
    raise AssertionError(endpoint)


class ReleaseReceiptTests(unittest.TestCase):
    def run_cli(self, current, response=None):
        output = io.StringIO()
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(mock.patch.object(publisher.Release, "__init__", return_value=None))
        stack.enter_context(mock.patch.object(publisher.Release, "get", side_effect=fake_get))
        stack.enter_context(mock.patch.object(publisher.Release, "current", side_effect=current))
        stack.enter_context(mock.patch.object(publisher.Release, "frozen_source",
                                             side_effect=lambda n: OLD_SOURCE if n == 10 else SOURCE))
        stack.enter_context(mock.patch.object(publisher.Release, "rated_samples",
                                             return_value=["sample-1", "sample-2", "sample-3", "sample-4"]))
        call = stack.enter_context(mock.patch.object(publisher.Release, "call"))
        if response is None:
            call.side_effect = AssertionError("No submission should be sent")
        else:
            call.return_value = response
        record = stack.enter_context(mock.patch.object(publisher, "record"))
        stack.enter_context(mock.patch.object(publisher, "git", side_effect=fake_git))
        stack.enter_context(mock.patch.object(publisher, "request",
                                             side_effect=AssertionError("Offline test attempted network access")))
        stack.enter_context(mock.patch.object(sys, "argv", ["tank-publish.py", "--candidate", COMMIT,
                                                           "--baseline-version", "10"]))
        stack.enter_context(contextlib.redirect_stdout(output))
        return output, call, record

    def test_source_already_active_at_start_saves_an_active_receipt(self):
        output, call, record = self.run_cli([ACTIVE])
        publisher.main()
        receipt, digest = record.call_args.args
        self.assertEqual(receipt["status"], "already_active")
        self.assertEqual(receipt["version"]["number"], 17)
        self.assertEqual(digest, DIGEST)
        self.assertEqual(json.loads(output.getvalue()) ["status"], "already_active")
        call.assert_not_called()

    def test_retry_recovery_saves_an_active_receipt_without_a_second_submission(self):
        output, call, record = self.run_cli([OLD, ACTIVE, ACTIVE])
        publisher.main()
        receipt, digest = record.call_args.args
        self.assertEqual(receipt["status"], "already_active")
        self.assertTrue(receipt["already_active"])
        self.assertNotIn("admission", receipt)
        self.assertNotIn("auto_match", receipt)
        self.assertEqual(receipt["version"]["number"], 17)
        self.assertEqual(digest, DIGEST)
        self.assertEqual(json.loads(output.getvalue().splitlines()[-1])["status"], "already_active")
        call.assert_not_called()

    def test_normal_release_keeps_its_admission_and_matchmaking_receipt(self):
        response = (201, {"version": {"number": 17, "code_hash": DIGEST},
                          "admission": {"status": "passed"},
                          "entry": {"state": "active", "auto_match": True}}, 0)
        output, call, record = self.run_cli([OLD, OLD, ACTIVE], response)
        publisher.main()
        receipt, _ = record.call_args.args
        self.assertEqual(receipt["status"], "published")
        self.assertEqual(receipt["admission"], "passed")
        self.assertTrue(receipt["auto_match"])
        self.assertEqual(receipt["version"]["code_hash"], DIGEST)
        self.assertEqual(json.loads(output.getvalue().splitlines()[-1])["status"], "published")
        self.assertEqual(call.call_count, 1)
        self.assertEqual(call.call_args.kwargs["method"], "POST")

    def test_active_version_change_still_prevents_final_confirmation(self):
        other = {"number": 18, "code_hash_short": "0" * 12}
        _, call, _ = self.run_cli([OLD, ACTIVE, other])
        with self.assertRaisesRegex(RuntimeError, "did not confirm the pinned source"):
            publisher.main()
        call.assert_not_called()


class RankedSampleTests(unittest.TestCase):
    def fixture(self, names, summaries):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        traces = root / "traces"
        traces.mkdir()
        for name in names:
            (traces / name).write_text("fixture")
        checked = mock.Mock(side_effect=lambda file: summaries[file.name])
        self.addCleanup(mock.patch.stopall)
        mock.patch.object(publisher, "DATA", root).start()
        mock.patch.object(publisher, "load_reporter", return_value=SimpleNamespace(game_summary=checked)).start()
        return checked

    def test_only_current_api_jobs_use_the_full_reporter_validator(self):
        checked = self.fixture(["owned-seat-1.jsonl", "old-seat-2.jsonl", "unrelated-seat-0.jsonl"], {
            "owned-seat-1.jsonl": {"job": "owned", "seat": 1, "source_sha256": DIGEST},
            "old-seat-2.jsonl": {"job": "old", "seat": 2, "source_sha256": "other-source"}})
        samples = publisher.verified_local_samples({("owned", 1), ("old", 2), ("missing", 3)}, DIGEST)
        self.assertEqual(samples, ["owned"])
        self.assertEqual([call.args[0].name for call in checked.call_args_list],
                         ["old-seat-2.jsonl", "owned-seat-1.jsonl"])

    def test_an_eligible_trace_that_fails_validation_stops_the_release(self):
        checked = self.fixture(["owned-seat-1.jsonl"], {})
        checked.side_effect = ValueError("Incomplete or mismatched training trace")
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            publisher.verified_local_samples({("owned", 1)}, DIGEST)

    def test_filename_alone_does_not_establish_owned_job_and_seat_identity(self):
        self.fixture(["owned-seat-1.jsonl"], {"owned-seat-1.jsonl": {
            "job": "different-job", "seat": 1, "source_sha256": DIGEST}})
        self.assertEqual(publisher.verified_local_samples({("owned", 1)}, DIGEST), [])


if __name__ == "__main__":
    unittest.main()
