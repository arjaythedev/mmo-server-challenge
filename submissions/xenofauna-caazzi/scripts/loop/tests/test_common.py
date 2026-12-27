#!/usr/bin/env python3
import hashlib
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import common


class CanonicalJsonTests(unittest.TestCase):
    def test_canonical_bytes_sorted_and_compact(self):
        self.assertEqual(
            common.canonical_json_bytes({"b": 1, "a": [2, 3]}),
            b'{"a":[2,3],"b":1}',
        )
        self.assertEqual(
            common.canonical_json_bytes({"a": [2, 3], "b": 1}),
            common.canonical_json_bytes({"b": 1, "a": [2, 3]}),
        )

    def test_sha256_json_stability(self):
        obj1 = {"z": "last", "a": {"y": 2, "x": 1}}
        obj2 = {"a": {"x": 1, "y": 2}, "z": "last"}
        digest = common.sha256_json(obj1)
        self.assertEqual(digest, common.sha256_json(obj2))
        self.assertEqual(
            digest,
            hashlib.sha256(common.canonical_json_bytes(obj1)).hexdigest(),
        )

    def test_sha256_file(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "data.bin"
            payload = b"hello\x00world\n" * 100
            path.write_bytes(payload)
            self.assertEqual(common.sha256_file(path), hashlib.sha256(payload).hexdigest())

    def test_utc_now_iso(self):
        value = common.utc_now_iso()
        self.assertRegex(value, r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ledger = Path(self.tmp.name) / "nested" / "LOOP_LEDGER.jsonl"

    def tearDown(self):
        self.tmp.cleanup()

    def test_missing_ledger_is_empty(self):
        self.assertEqual(common.read_ledger(self.ledger), [])

    def test_append_read_round_trip_and_blank_lines(self):
        rec1 = {"type": "experiment", "id": "exp-1", "nested": {"b": 2, "a": 1}}
        rec2 = {"type": "note", "id": "n-1", "text": "hello"}
        common.append_ledger(self.ledger, rec1)
        common.append_ledger(self.ledger, rec2)
        # Insert a blank line and extra whitespace manually.
        with open(self.ledger, "a", encoding="utf-8") as handle:
            handle.write("\n   \n")
        records = common.read_ledger(self.ledger)
        self.assertEqual(records, [rec1, rec2])
        raw_lines = self.ledger.read_text(encoding="utf-8").splitlines()
        self.assertEqual(json.loads(raw_lines[0]), rec1)
        self.assertEqual(raw_lines[0], common.canonical_json_bytes(rec1).decode("utf-8"))

    def test_type_required(self):
        with self.assertRaises(common.LedgerError):
            common.append_ledger(self.ledger, {"id": "x"})
        with self.assertRaises(common.LedgerError):
            common.append_ledger(self.ledger, {"type": ""})
        not_a_dict: Any = ["not", "a", "dict"]
        with self.assertRaises(common.LedgerError):
            common.append_ledger(self.ledger, not_a_dict)
        self.assertFalse(self.ledger.exists())

    def test_corrupted_line_reports_line_number(self):
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        self.ledger.write_text(
            '{"type":"ok","n":1}\n\n{"type":"broken" \n{"type":"ok","n":2}\n',
            encoding="utf-8",
        )
        with self.assertRaises(common.LedgerError) as cm:
            common.read_ledger(self.ledger)
        self.assertIn(":3:", str(cm.exception))
        self.assertIn("corrupted JSON line", str(cm.exception))

    def test_non_object_line_rejected(self):
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        self.ledger.write_text("[1, 2, 3]\n", encoding="utf-8")
        with self.assertRaises(common.LedgerError) as cm:
            common.read_ledger(self.ledger)
        self.assertIn(":1:", str(cm.exception))

    def test_concurrent_appends_do_not_interleave(self):
        count = 24
        errors = []

        def worker(index):
            try:
                payload = {"type": "concurrent", "index": index, "pad": "x" * 2000}
                common.append_ledger(self.ledger, payload)
            except Exception as exc:  # pragma: no cover - failure path
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(count)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(errors, [])
        records = common.read_ledger(self.ledger)
        self.assertEqual(len(records), count)
        self.assertEqual(sorted(record["index"] for record in records), list(range(count)))
        for record in records:
            self.assertEqual(record["type"], "concurrent")
            self.assertEqual(len(record["pad"]), 2000)

    def test_load_json(self):
        path = Path(self.tmp.name) / "value.json"
        path.write_text('{"a": 1}', encoding="utf-8")
        self.assertEqual(common.load_json(path), {"a": 1})


if __name__ == "__main__":
    unittest.main()
