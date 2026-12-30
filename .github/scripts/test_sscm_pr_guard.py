"""Run with python3 -IB .github/scripts/test_sscm_pr_guard.py."""
from collections import Counter
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("guard", Path(__file__).with_name("sscm_pr_guard.py"))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
git = guard.git


def fake():
    return "pass" + "word" + "=" + "1234567890"


class Policy(unittest.TestCase):
    def test_workflow_verdict(self):
        workflow = (Path(__file__).resolve().parents[2] / guard.FLOW).read_text()
        _, block = workflow.split("# SSCM verdict v1")
        script, _ = block.split("# End SSCM verdict")
        base, head = "a"*40, "b"*40
        pair = f"{base}:{head}"
        valid = dict(SSCM_BASE=base, SSCM_HEAD=head, SSCM_HISTORY="success",
                     SSCM_TESTS="success", SSCM_HISTORY_PAIR=pair, SSCM_TEST_PAIR=pair)

        def passes(**changes):
            return subprocess.run(["bash", "-eu", "-c", script], env=valid | changes).returncode == 0

        self.assertTrue(passes())
        for key in ("SSCM_HISTORY_PAIR", "SSCM_TEST_PAIR"):
            for wrong in ("", f"{head}:{head}", f"{base}:{base}"):
                self.assertFalse(passes(**{key: wrong}))
        for key in ("SSCM_HISTORY", "SSCM_TESTS"):
            for result in ("failure", "skipped", "cancelled", ""):
                self.assertFalse(passes(**{key: result}))
        bad = f"{base}:{head.upper()}"
        self.assertFalse(passes(SSCM_HEAD=head.upper(), SSCM_HISTORY_PAIR=bad, SSCM_TEST_PAIR=bad))

    def test_assignment(self):
        for line in [fake(), "x(); " + fake(), "auth_" + "token" + ": " + "'example123'",
                     "secret" + " = " + '"example123"', "apiKey" + " = 987654",
                     "const token = current; " + fake(), "Bearer " + "a"*30]:
            self.assertTrue(guard.sensitive(line, True), line)

    def test_identifiers(self):
        for line in ["const token = readToken();", "token" + ": SessionToken",
                     "async function token(value: string)", "token" + " = current",
                     "let token = context.read(); token" + " = nextValue", "self.token" + " = other.value",
                     "https://example.org/docs/token", "getToken(): Token"]:
            self.assertFalse(guard.sensitive(line, True), line)
        self.assertTrue(guard.sensitive("token" + "=configValue"))

    def test_generated(self):
        for name in ["a/dist/out.js", "eval/fold/outputs/table.csv",
                     "nested/assessments/set/results.json", "a/.env.dev", "run/log.pyc"]:
            self.assertRaises(guard.Rejected, guard.path_policy, name)

    def test_locks(self):
        for name in ["inputs/historical/2/package-lock.json", "old/deno.lock",
                     "nested/pnpm-lock.yaml.bak", "archive/v2/a.lock", "deno.lock.1"]:
            self.assertRaises(guard.Rejected, guard.path_policy, name)
        for name in ["web/package-lock.json", "deno.lock", "versions/current/pnpm-lock.yaml"]:
            guard.path_policy(name)

    def test_web(self):
        ok = b"ok 1 - case\n# pass 1\n# skipped 0\n# todo 0"
        self.assertEqual(guard.web_results(ok, "web"), {("web", "case"): 1})
        self.assertRaises(guard.Rejected, guard.web_results, ok.replace(b"case", b"case # SKIP"), "web")

    def test_ignored_and_empty(self):
        for item in ['<testcase classname="./a" name="x"><skipped/></testcase>', '']:
            xml = '<testsuites tests="1">' + item + '</testsuites>'
            self.assertRaises(guard.Rejected, guard.deno_results, xml, ["a"])

    def test_root_counters(self):
        case = '<testcase classname="./a" name="x"/>'
        for key in ("skipped", "errors", "failures", "disabled"):
            xml = f'<testsuites tests="1" {key}="1">{case}</testsuites>'
            self.assertRaises(guard.Rejected, guard.deno_results, xml, ["a"])

    def test_suite_counters(self):
        for key in ("skipped", "errors", "failures", "disabled", "tests"):
            group = 'tests="2"' if key == "tests" else f'tests="1" {key}="1"'
            xml = (f'<testsuites tests="1"><testsuite {group}>'
                   '<testcase classname="./a" name="ok"/></testsuite></testsuites>')
            self.assertRaises(guard.Rejected, guard.deno_results, xml, ["a"])

    def test_controlled_live_exception(self):
        file, name = guard.LIVE
        xml = ('<testsuites tests="2" failures="0" errors="0"><testsuite tests="2" disabled="1">'
               f'<testcase classname="{file}" name="offline"/>'
               f'<testcase classname="{file}" name="{name}"><skipped/></testcase>'
               '</testsuite></testsuites>')
        self.assertEqual(guard.deno_results(xml, [file[2:]], True), {(file, "offline"): 1})
        for bad in [xml.replace(name, "other"), xml.replace('disabled="1"', 'disabled="0"'),
                    xml.replace('failures="0"', 'skipped="0"')]:
            self.assertRaises(guard.Rejected, guard.deno_results, bad, [file[2:]], True)

    def test_identity(self):
        for got in [Counter(), Counter(a=1, b=1), Counter(b=2)]:
            self.assertRaises(guard.Rejected, guard.compare, Counter(a=2), got)
        guard.compare(Counter(a=2), Counter(a=2, b=1))

    def test_candidate_artifacts(self):
        for abi, package in [(b"interface", b"candidate"), (b"changed", b"candidate"),
                             (b"interface", b"")]:
            with self.subTest(abi=abi, package=package), tempfile.TemporaryDirectory() as td:
                checkout = Path(td) / "checkout"
                contract = checkout / "contracts/eco-label"
                release = contract / "releases/unified-myfish-v1-20260813-r3"
                frozen = release / "unified-registry"
                frozen.mkdir(parents=True)
                (frozen / "index.ts").write_bytes(b"old")
                (frozen / "index.abi").write_bytes(b"interface")
                (frozen / "index.wasc").write_bytes(b"original")
                digest = guard.hashlib.sha256(b"original").hexdigest()
                (release / "SHA256SUMS").write_text(digest + "  unified-registry/index.wasc")
                unified = contract / "unified-registry"
                (unified / "assembly").mkdir(parents=True)
                (unified / "assembly/index.ts").write_bytes(b"new")
                (unified / "config").mkdir()
                base = {}
                for name in ("package.json", "tsconfig.json", "config/myfish.js"):
                    (unified / name).write_bytes(b"config")
                    base["contracts/eco-label/unified-registry/" + name] = ("100644", "fixture")

                def compile_fixture(build, command, env):
                    if command[-1] == "compile":
                        self.assertEqual((build / "assembly/index.ts").read_bytes(), b"new")
                        (build / "dist").mkdir()
                        (build / "dist/index.abi").write_bytes(abi)
                        (build / "dist/index.wasc").write_bytes(package)

                with patch.object(guard, "blob_bytes", return_value=b"config"), \
                        patch.object(guard, "run", compile_fixture):
                    if abi == b"interface" and package:
                        guard.prepare_contract(checkout, {}, base)
                        self.assertEqual((unified / "dist/index.wasc").read_bytes(), package)
                    else:
                        self.assertRaises(guard.Rejected, guard.prepare_contract, checkout, {}, base)
                self.assertEqual((frozen / "index.wasc").read_bytes(), b"original")

    def test_failure_stops(self):
        self.assertRaises(guard.Rejected, guard.run, ".", ["git", "not-a-command"], {})

    def test_metadata(self):
        repo = {"full_name": guard.REPO}
        base, head = "a"*40, "b"*40
        p = dict(number=2, body="Closes #1", state="open",
                 base=dict(ref="main", repo=repo, sha=base), head=dict(ref="topic", repo=repo, sha=head))
        event = dict(number=2, repository=repo, pull_request=p)
        i = dict(number=1, url="https://github.com/"+guard.REPO+"/issues/1", state="OPEN")
        rows = [dict(p, merged_at=None)]
        self.assertEqual(guard.metadata(event, p, i, base, rows), (head, []))
        for bad in [dict(p, state="closed"), dict(p, base=dict(p["base"], ref="topic")),
                    dict(p, head=dict(p["head"], sha=base)), dict(p, body="see #1")]:
            self.assertRaises(guard.Rejected, guard.metadata, event, bad, i, base, rows)
        self.assertRaises(guard.Rejected, guard.metadata, event, p, dict(i, state="CLOSED"), base, rows)


class History(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(temp.name)
        git("init", "-q", "-b", "main")
        git("config", "user.name", "fixture")
        git("config", "user.email", "synthetic@example.invalid")
        self.base = self.add("a_test.ts", "original")
        git("checkout", "-qb", "candidate")

    def add(self, name, value, message="fixture"):
        p = Path(name)
        p.parent.mkdir(exist_ok=True, parents=True)
        if value is None:
            p.unlink()
        else:
            p.write_text(value)
        git("add", "-A")
        git("commit", "-qm", message)
        return git("rev-parse", "HEAD").decode().strip()

    def test_normal(self):
        guard.audit(self.base, self.add("file", "ok"), [])

    def test_reviewed_header(self):
        old, new = guard.OLD_HEADER, guard.NEW_HEADER
        base = self.add("a_test.ts", old)
        guard.audit(base, self.add("a_test.ts", new), [])
        for content in (new.replace("fake", "other"), new + "\n" + new, old + "\n" + new,
                        new + " " + fake()):
            git("checkout", "-q", "--detach", base)
            self.assertRaises(guard.Rejected, guard.audit, base, self.add("a_test.ts", content), [])
        git("checkout", "-q", "--detach", base)
        self.assertRaises(guard.Rejected, guard.audit, base, self.add("b_test.ts", new), [])
        git("checkout", "-q", "--detach", base)
        self.add("other_test.ts", old)
        self.add("other_test.ts", new)
        self.assertRaises(guard.Rejected, guard.audit, base, self.add("other_test.ts", None), [])

    def test_frozen_history(self):
        path = guard.RELEASES + "fixture/index.ts"
        base = self.add(path, "original")
        self.add(path, "changed")
        self.assertRaisesRegex(guard.Rejected, "frozen", guard.audit, base,
                               self.add(path, "original"), [])

    def test_deleted_secret(self):
        self.add("config", fake())
        self.assertRaises(guard.Rejected, guard.audit, self.base, self.add("config", None), [])

    def test_message(self):
        bad = self.add("file", "ok", fake())
        self.assertRaises(guard.Rejected, guard.audit, self.base, bad, [])

    def test_lock_copies_deleted_later(self):
        for name in ("deno (1).lock", "web/pnpm-lock (1).yaml", "package-lock (2).json",
                     "deno（1）.lock", "web/pnpm-lock copy.yaml", "inputs/historical/2/package-lock.json"):
            with self.subTest(path=name):
                git("checkout", "-q", "--detach", self.base)
                self.add(name, "temporary")
                head = self.add(name, None)
                self.assertRaisesRegex(guard.Rejected, "lock", guard.audit, self.base, head, [])

    def test_current_locks(self):
        for name in ("deno.lock", "web/pnpm-lock.yaml", "web/package-lock.json"):
            head = self.add(name, "current")
        guard.audit(self.base, head, [])

    def test_large_intermediate(self):
        self.add("data", "a"*guard.LIMIT)
        self.assertRaises(guard.Rejected, guard.audit, self.base, self.add("data", None), [])

    def test_unmerged(self):
        foreign = self.add("file", "work")
        head = self.add("extra", "mine")
        self.assertRaises(guard.Rejected, guard.audit, self.base, head, [foreign])

    def test_patch(self):
        foreign = self.add("file", "work")
        git("checkout", "-qb", "other", self.base)
        self.add("extra", "mine")
        head = self.add("file", "work")
        self.assertRaises(guard.Rejected, guard.audit, self.base, head, [foreign])

    def test_same_path(self):
        foreign = self.add("file", "work")
        git("checkout", "-qb", "other", self.base)
        guard.audit(self.base, self.add("file", "independent"), [foreign])

    def test_missing_suite(self):
        self.assertRaises(guard.Rejected, guard.audit, self.base, self.add("a_test.ts", None), [])

    def test_mixed(self):
        self.add("business.ts", "change")
        self.add("business.ts", None)
        for f in guard.FILES:
            head = self.add(f, "policy")
        self.assertRaises(guard.Rejected, guard.audit, self.base, head, [], True)

    def test_bootstrap(self):
        for f in guard.FILES:
            head = self.add(f, "policy")
        guard.audit(self.base, head, [], True)


if __name__ == "__main__":
    unittest.main()
