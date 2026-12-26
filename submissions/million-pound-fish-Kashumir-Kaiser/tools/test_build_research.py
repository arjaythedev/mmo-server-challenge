"""Owner-run checks of build research helpers, without compiling the server."""
import json
import resource
from pathlib import Path
import tempfile
import unittest

from bench import digest
from budget_build import checked_profile
from kernel_probe import choose
from research_host import identity_key
from profile_training import evidence
from auto_pgo import moving_scene, retry_population, training_limit


class TrainingPolicy(unittest.TestCase):
    def test_retry_keeps_population_on_long_route(self):
        self.assertEqual(retry_population(1200, "chasing crowd did not form"), 1200)
        self.assertEqual(retry_population(1200, "missing pack samples"), 1200)
        self.assertEqual(retry_population(1200, "insufficient tick coverage"), 800)
        self.assertEqual(retry_population(1, "insufficient tick coverage"), 1)

    def test_socket_allowance_covers_optional_scene_without_lowering_soft_limit(self):
        inf = resource.RLIM_INFINITY
        self.assertEqual(training_limit(1024, 65535, 1200, 5600), 6112)
        self.assertEqual(training_limit(1024, 2048, 1200, 5600), 2048)
        self.assertEqual(training_limit(1024, inf, 1200, 5600), 6112)
        self.assertEqual(training_limit(inf, inf, 1200, 5600), inf)
        self.assertEqual(training_limit(8192, 16384, 1200, 5600), 8192)
        self.assertEqual(training_limit(1024, 65535, 1200, 0), 1712)


class ProbeSelection(unittest.TestCase):
    def fixture(self, scalar, avx2, avx512):
        rows = []
        for scene in ("sparse", "dense"):
            for name, vals in (("scalar", scalar), ("avx2", avx2), ("avx512", avx512)):
                for round_no, ns in enumerate(vals):
                    rows.append(dict(scene=scene, kernel=name, round=round_no, ns_per_lane=ns))
        return dict(supported=["scalar", "avx2", "avx512"], auto="avx2",
                    rounds=3, rows=rows)

    def test_clear_gain(self):
        result = self.fixture([10, 10, 10], [5, 5, 5], [3, 3, 3])
        self.assertEqual(choose(result, "auto", .03)[0], "avx512")

    def test_noise_keeps_control(self):
        result = self.fixture([10, 10, 10], [5, 5, 5], [4, 5, 6])
        self.assertEqual(choose(result, "auto", .03)[0], "auto")

    def test_incomplete_sample(self):
        result = self.fixture([10, 10, 10], [5, 5, 5], [3, 3, 3])
        result["rows"].pop()
        with self.assertRaises(ValueError):
            choose(result, "auto", .03)

    def test_cache_key_order_and_config(self):
        self.assertEqual(identity_key(dict(a=1,b=2)), identity_key(dict(b=2,a=1)))
        self.assertNotEqual(identity_key(dict(a=1,b=2)), identity_key(dict(a=1,b=3)))


class SavedProfile(unittest.TestCase):
    def test_profile_identity_and_hash(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profile, bot, terrain = (root / f for f in ("merged.profdata", "bot", "terrain"))
            for path in (profile, bot, terrain):
                path.write_bytes(path.name.encode())
            identity = dict(source_status="", source_commit="test")
            runtime, context = dict(TIDE_AOI="auto"), dict(workers=4)
            manifest = {
                "profile_build_identity": identity, "runtime_settings": runtime,
                "training_context": context, "bot_sha256": digest(bot),
                "terrain_sha256": digest(terrain),
                "merged_profile": {"sha256": digest(profile)},
                "scenes": [{"name": "smoke"}], "args": {"train_seeds": [42]},
                "training": [{"accepted": True, "scene": {"name": "smoke"}, "seed": 42}],
            }
            path = root / "manifest.json"
            path.write_text(json.dumps(manifest))
            self.assertTrue(checked_profile(path, profile, identity, runtime, context, bot, terrain)["bot_verified"])
            with self.assertRaises(ValueError):
                checked_profile(path, profile, {**identity, "source_commit": "other"}, runtime, context, bot, terrain)
            with self.assertRaises(ValueError):
                checked_profile(path, profile, identity, runtime, {"workers": 8}, bot, terrain)
            manifest["training"] = []
            path.write_text(json.dumps(manifest))
            with self.assertRaises(ValueError):
                checked_profile(path, profile, identity, runtime, context, bot, terrain)
            manifest["training"] = [{"accepted": True, "scene": {"name": "smoke"}, "seed": 42}]
            path.write_text(json.dumps(manifest))
            profile.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                checked_profile(path, profile, identity, runtime, context, bot, terrain)


class TrainingEvidence(unittest.TestCase):
    def fixture(self, directory, records=32, pack=True, send=True,
                void=False, protocol=0, odds=True):
        case = Path(directory)
        scene = dict(name="test", count=10, seconds=15, warmup="instant",
                     weight=1, min_periods=0, min_records_per_viewer=16)
        counters = dict(tick_slots=3000, ticks=3000, proto_violations=protocol,
                        dgrams_in=3000, bytes_in=100000, loop_iters=100,
                        loop_slow=5 if void else 0)
        step = dict(players=10, verdict="void" if void else "pass",
                    failures=[], counters=counters)
        report = dict(mode="hold", void=void, valid=True, score=10,
                      odds_pass=odds, odds_conclusive=True, steps=[step])
        (case / "referee.json").write_text(json.dumps(report))
        (case / "summary.json").write_text(json.dumps(
            dict(server_exit=0, bot_exit=3 if void else 0, status="void" if void else "pass")))
        (case / "config.json").write_text("{}")
        (case / "bot.log").write_text("")
        lines = [f"fanout_sample tick=101 viewers=2 state_records={records*2}"]
        if pack:
            lines.append("udp_pack_sample tick=101 session=1 path=contiguous "
                         "state_records=8 datagrams=1 contiguous_bytes_written=120")
        if send:
            lines.append("udp_send_sample socket=0 descriptors=1 service_batches=1")
        (case / "server.log").write_text("\n".join(lines))
        return case, scene

    def test_moving_scene_respects_budget_and_requires_real_multi_packet_work(self):
        self.assertIsNone(moving_scene(5600, 95, 16, 157))
        self.assertIsNone(moving_scene(0, 95, 16, 240))
        self.assertIsNone(moving_scene(5000, 95, 16, 240))
        self.assertEqual(moving_scene(5600, 95, 16, 158)["seconds"], 90)
        self.assertEqual(moving_scene(5600, 95, 16, 240)["seconds"], 95)
        with tempfile.TemporaryDirectory() as tmp:
            case, scene = self.fixture(tmp, records=100)
            scene.update(moving=True, min_periods=1, min_records_per_viewer=64)
            report = json.loads((case / "referee.json").read_text())
            report["steps"][0]["counters"].update(chase_n=4, chase_near=3)
            (case / "referee.json").write_text(json.dumps(report))
            (case / "bot.log").write_text(
                "hotspot period: 2 of 4 chasers inside the radius (50%), 3 within 1.5 radii")
            self.assertFalse(evidence(case, scene, 0)["accepted"])
            with (case / "server.log").open("a") as log:
                log.write("\nfanout_sample tick=1717 viewers=2 state_records=192\n")
                log.write("udp_pack_sample tick=1717 datagrams=2 state_records=105\n")
            self.assertFalse(evidence(case, scene, 0)["accepted"])
            with (case / "server.log").open("a") as log:
                log.write("udp_pack_sample tick=1717 datagrams=3 state_records=256\n")
            self.assertTrue(evidence(case, scene, 0)["accepted"])

    def test_dense_and_light_are_distinct(self):
        with tempfile.TemporaryDirectory() as tmp:
            case, scene = self.fixture(tmp)
            self.assertEqual(evidence(case, scene, 0)["workload_quality"], "dense")
            case, scene = self.fixture(tmp, records=8)
            self.assertFalse(evidence(case, scene, 0)["accepted"])
            item = evidence(case, scene, 0, permit_light=True)
            self.assertTrue(item["accepted"])
            self.assertEqual(item["workload_quality"], "light")
            self.assertFalse(item["density_target_met"])

    def test_missing_pack_or_service_never_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            for pack, send in ((False, True), (True, False)):
                case, scene = self.fixture(tmp, pack=pack, send=send)
                item = evidence(case, scene, 0, permit_light=True)
                self.assertFalse(item["accepted"])
                self.assertTrue(item["data_plane_missing"])

    def test_inline_service_without_a_sender_ring(self):
        with tempfile.TemporaryDirectory() as tmp:
            case, scene = self.fixture(tmp, send=False)
            log = case / "server.log"
            original = log.read_text()
            for count in (0, 16):
                log.write_text(original + f"\nudp_send_sample socket=3 descriptors={count} "
                               "service_batches=1 dispatch_to_service_us=0 service_us=12 service_drops=0\n")
                item = evidence(case, scene, 0, permit_light=True)
                self.assertEqual(item["accepted"], count > 0)
                work = item["sampled_work"]
                self.assertEqual(work["send"]["descriptors"], count)
                self.assertEqual(work["sender_max_queue_wait_us"], 0)
                self.assertEqual(work["ring_samples"], 0)

    def test_generator_void_and_semantic_failure_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            case, scene = self.fixture(tmp, void=True)
            item = evidence(case, scene, 1, permit_light=True)
            self.assertFalse(item["accepted"])
            self.assertEqual(item["training_status"], "generator-void")
            self.assertEqual(item["generator_slow_fraction"], .05)
            case, scene = self.fixture(tmp, protocol=1)
            self.assertEqual(evidence(case, scene, 0, permit_light=True)["training_status"],
                             "semantic-failure")
            case, scene = self.fixture(tmp, odds=False)
            self.assertFalse(evidence(case, scene, 0, permit_light=True)["accepted"])


if __name__ == "__main__":
    unittest.main()
