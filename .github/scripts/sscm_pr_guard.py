"""Antchain PR checks. Read Git objects, never import the submitted service."""
import collections
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

REPO = "jianchuanqi/antchain"
SCRIPT = ".github/scripts/sscm_pr_guard.py"
TEST = ".github/scripts/test_sscm_pr_guard.py"
FLOW = ".github/workflows/sscm-pr-guard.yml"
FILES = {SCRIPT, TEST, FLOW, ".github/sscm-pr-guard.md"}
LIMIT = 2_000_000
LIVE = ("./src/core/tcs/client_test.ts",
        "TCS integration creates a new privacy instance and reads sample data")


class Rejected(Exception):
    pass


def require(value, reason):
    if not value:
        raise Rejected(reason)


def git(*args, data=None):
    return subprocess.run(["git", "--no-replace-objects", *args], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout


def oid(value):
    require(re.fullmatch("[a-f0-9]{40}", value or ""), "bad revision")
    return value


def metadata(event, current, issue, main, inventory):
    p = event["pull_request"]
    require(event["repository"]["full_name"] == REPO and current["state"] == "open"
            and current["number"] == event["number"] == p["number"], "wrong PR")
    for version in (current, p):
        require(version["base"]["repo"]["full_name"] == REPO
                and version["base"]["ref"] == "main"
                and version["head"]["repo"]["full_name"] == REPO
                and version["head"]["sha"] == p["head"]["sha"]
                and version["head"]["ref"] == p["head"]["ref"], "source, target or head changed")
    require(main == p["base"]["sha"] and current["body"] == p["body"], "stale event")
    require(issue["state"] == "OPEN" and issue["url"] ==
            f"https://github.com/{REPO}/issues/{issue['number']}", "own open Issue required")
    links = re.findall(r"(?im)^\s*(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s+"
                       r"(?:(?:jianchuanqi/antchain)?#|https://github.com/jianchuanqi/antchain/issues/)"
                       r"([1-9]\d*)\s*\.?\s*$", current["body"] or "")
    require(links == [str(issue["number"])], "one explicit closing reference required")
    rows = {r["number"]: r for r in inventory}
    require(len(rows) == len(inventory) and rows[current["number"]]["head"]["sha"] ==
            p["head"]["sha"], "incomplete PR inventory")
    others = [oid(r["head"]["sha"]) for r in inventory
              if not r["merged_at"] and r["number"] != p["number"]]
    return oid(p["head"]["sha"]), others


# Literal checks are intentionally independent of file names and test directories.
ASSIGN = re.compile(
    r"""(?ix)(?<![\w-])["']?(?:[\w-]*[_-])?(?:token|password|passwd|secret|api[_-]?key|
    access[_-]?key(?:[_-]?secret)?|private[_-]?key|client[_-]?secret|auth[_-]?token|
    access[_-]?token|refresh[_-]?token|authorization)["']?\s*(?::(?:\s*string\s*=)?|=(?!=|>))\s*
    (?P<value>["'`][^"'\n`]+["'`]|[^\s,;}\]]+)""")
RAW = re.compile(r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|"
                 r"(?:gh[pousr]_|github_pat_)[\w-]{16,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|"
                 r"(?i:\bBearer\s+[a-z0-9_.~-]{12,}|\w+://[^\s/:@]+:[^\s/@]+@)")
CODE = {".ts", ".js", ".py", ".tsx", ".jsx", ".mjs", ".cjs", ".java", ".sol"}


def sensitive(line, source=False):
    if RAW.search(line):
        return True
    for m in ASSIGN.finditer(line):
        value = m["value"]
        if value.lower() in ("basic", "bearer") and line[m.end():].lstrip().startswith("$"):
            continue
        if value in ("null", "undefined", "None", "false", "true"):
            continue
        if source and value[0] not in "'\"`" and re.match(r"[A-Za-z_$]", value):
            if re.match(r"^(?:[a-zA-Z_$][\w$]*\.)*[\w$]+\(", value):
                continue
            left = line[:m.start()].rstrip()
            if (not left or left.endswith((";", "{", "}", ",", "(", ".", "const", "let", "var",
                                           "public", "private", "readonly", "export"))
                    and re.fullmatch(r"[A-Za-z_$][\w$.?<>|\[\]]*", value)):
                continue
        if len(value.strip("'\u0022`")) >= 4:
            return True
    return False


def path_policy(name):
    p = PurePosixPath(name.lower())
    require(not re.search(r"[\x00-\x1f\x7f]", name) and "\\" not in name, "unsafe path")
    require(not set(p.parts) & {"dist", "coverage", "node_modules", ".deno", ".codex-local",
                                "__pycache__", "test-results", "playwright-report", ".cache"}
            and not re.search(r"(^|/)(?:\.env(?:\..*)?|.*\.(?:key|p12|pem|log|pyc|wasm|wasc))$", str(p))
            and not re.search(r"(?:^|/)(?:eval(?:uation)?s?|benchmarks?|assessments?)/(?:.*/)?"
                              r"(?:outputs?|reports?|results?|runs?|artifacts?)(?:[./_-]|$)", str(p)),
            "generated or private path")
    if re.search(r"(?:^|[.\s_-])lock(?:file)?(?=[^a-z0-9]|$)", p.name):
        require(not re.search(r"[(（]\s*(?:\d+|copy|副本)\s*[)）]|(?:^|[.\s_-])"
                              r"(?:copy|duplicate|副本|拷贝)(?:[.\s_-]|$)", p.name),
                "duplicate lock")
        require(not re.search(r"(?:^|[./_-])(?:histor(?:y|ical)|old|backup|bak|archives?|previous|"
                              r"snapshot|copy|legacy|v?\d+(?:\.\d+)*)(?:[./_-]|$)", str(p))
                and not re.search(r"\.lock\.|lock\.(?:json|ya?ml)\.", p.name), "historical lock")


def tree(rev):
    files = {}
    for entry in git("ls-tree", "-rz", rev).split(b"\0"):
        if entry:
            meta, path = entry.split(b"\t", 1)
            mode, _, blob = meta.decode().split()
            files[path.decode()] = mode, blob
    return files


def blob_bytes(obj):
    return git("cat-file", "blob", obj)


# Only the header name changes in this reviewed synthetic test fixture.
HEADER = '        headers: { "%s": "fake" },'
OLD_HEADER = HEADER % "x-antchain-token"
NEW_HEADER = HEADER % "authorization"
RELEASES = "contracts/eco-label/releases/"


def inspect_blob(name, old, new, evidence, baseline):
    path_policy(name)
    require(new[0] in ("100644", "100755"), "link or submodule")
    size = int(git("cat-file", "-s", new[1]))
    require(size <= 32_000_000, "inspection budget exceeded")
    data = blob_bytes(new[1])
    if size >= LIMIT:
        require(any(r.get("path") == name and r.get("bytes") == size
                    and r.get("sha256") == hashlib.sha256(data).hexdigest()
                    and re.fullmatch(r"https://github.com/jianchuanqi/antchain/issues/[1-9]\d*", r.get("issue", ""))
                    and r.get("reason", "").strip() for r in evidence), "2 MB: missing main evidence")
    prior = blob_bytes(old[1]) if old else b""
    a, b = (v.decode("utf-8", "replace").splitlines() for v in (prior, data))
    source = PurePosixPath(name).suffix.lower() in CODE
    for line in (collections.Counter(b) - collections.Counter(a)):
        if sensitive(line, source):
            require(is_test(name) and line == NEW_HEADER and baseline
                    and a.count(OLD_HEADER) == b.count(NEW_HEADER) == 1
                    and OLD_HEADER not in b and NEW_HEADER not in a
                    and OLD_HEADER.encode() in blob_bytes(baseline[1]).splitlines(),
                    "possible sensitive value")


def revisions(base, head):
    return git("rev-list", "--reverse", "--topo-order", head, "^"+base).decode().split()


def parents(rev):
    return git("show", "-s", "--format=%P", rev).decode().split()


def patch(parent, rev):
    diff = git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--binary", parent, rev)
    result = git("patch-id", "--stable", data=diff).split()
    return result[0] if result else None


def audit(base, head, others, initial=False):
    require(git("rev-parse", "--is-shallow-repository").strip() == b"false", "shallow")
    common = git("merge-base", "--all", base, head).decode().splitlines()
    require(len(common) == 1 and common[0] in git("rev-list", "--first-parent", base).decode().splitlines(),
            "no unique main origin")
    current = revisions(base, head)
    require(current, "no new history")
    patches, foreign = set(), set()
    for other in set(others):
        for rev in revisions(base, other):
            foreign.add(rev)
            pp = parents(rev)
            if pp:
                patches.add(patch(pp[0], rev))
    require(not foreign.intersection(current), "includes unmerged PR")
    main = tree(base)
    record = main.get(".github/sscm-file-evidence.json")
    evidence = json.loads(blob_bytes(record[1])) if record else []
    touched = set()

    def delta(left, right, sync=None):
        for name in left.keys() | right.keys():
            before, after = left.get(name), right.get(name)
            if before == after or (sync is not None and after == sync.get(name)):
                continue
            require(not name.startswith(RELEASES) or after == main.get(name),
                    "frozen release changed")
            touched.add(name)
            require(not sensitive(name), "unsafe filename")
            if after:
                inspect_blob(name, before, after, evidence, main.get(name))

    for rev in current:
        pp = parents(rev)
        require(len(pp) in (1, 2), "unrelated history or octopus")
        require(not any(sensitive(x) for x in git("show", "-s", "--format=%B", rev)
                        .decode(errors="replace").splitlines()), "sensitive commit message")
        pid = patch(pp[0], rev)
        require(not pid or pid not in patches, "patch from another unmerged PR")
        sync = None
        if len(pp) == 2:
            require(not revisions(base, pp[1]), "merge is not a main sync")
            sync = tree(pp[1])
        delta(tree(pp[0]), tree(rev), sync)
    final = tree(head)
    delta(tree(common[0]), final, main)
    require(touched, "empty contribution")
    if initial:
        require(touched == FILES and FILES <= final.keys(), "unexpected bootstrap files")
    if touched & FILES:
        require(touched <= FILES and FILES <= final.keys(), "mixed or removed guard")
    require(not any(n.startswith(".github/workflows/") and n != FLOW for n in touched),
            "additional workflow requires review")
    require(all(n in final and final[n][0].startswith("100") for n in main if is_test(n)),
            "missing test file")
    print(f"checked {len(current)} commits and {len(others)} other unmerged PRs at {head}")


def is_test(path):
    return path.endswith(("_test.ts", ".test.ts", ".test.mjs"))


def history():
    folder = Path(os.environ["RUNNER_TEMP"])
    def read(name):
        return json.loads((folder / name).read_bytes())
    base = oid(read("main.json")["sha"])
    head, others = metadata(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes()),
                            read("pr.json"), read("issue.json"), base, read("prs.json"))
    require(git("rev-parse", "HEAD").decode().strip() == head, "checkout mismatch")
    audit(base, head, others, SCRIPT not in tree(base))


def run(directory, command, env, *, output=False):
    result = subprocess.run(command, cwd=directory, env=env, stdin=subprocess.DEVNULL,
                            stderr=subprocess.PIPE, stdout=subprocess.PIPE, timeout=300)
    if result.returncode:
        # Never echo arbitrary subprocess output into a workflow command stream.
        raise Rejected(f"{command[0]} {command[1]} failed ({result.returncode})")
    return result.stdout if output else None


def deno_results(xml, files, live=False):
    root = ET.fromstring(xml)
    require(root.tag == "testsuites", "invalid Deno report")
    for group in [root, *root.iter("testsuite")]:
        cases = list(group.iter("testcase"))
        omitted = sum(case.find("skipped") is not None for case in cases)
        require(group.get("tests") == str(len(cases)), "test summary mismatch")
        for key, count in (("errors", 0), ("failures", 0), ("disabled", omitted),
                           ("skipped", omitted)):
            if key in group.attrib:
                require(group.attrib[key] == str(count), "inconsistent test counter")
    passed, skipped = collections.Counter(), []
    for case in root.iter("testcase"):
        key = (case.attrib["classname"], case.attrib["name"])
        require(not case.findall("error") and not case.findall("failure")
                and len(case.findall("skipped")) <= 1, "test failed")
        if case.findall("skipped"):
            skipped.append(key)
        else:
            passed[key] += 1
    require(skipped == ([LIVE] if live else []), "unexpected ignored test")
    require(set(files) == {name.removeprefix("./") for name, _ in passed},
            "empty or missing test file")
    require(sum(passed.values()) + len(skipped) == int(root.attrib["tests"]), "wrong test total")
    return passed


def web_results(tap, file):
    lines = tap.decode().splitlines()
    require(not any(re.search(r"(?i)^not ok |^ok .*# (?:skip|todo)\b", line) for line in lines),
            "web skipped or failed")
    cases = collections.Counter((file, m[1]) for line in lines
                                if (m := re.fullmatch(r"ok \d+ - (.*)", line)))
    require(cases and f"# pass {sum(cases.values())}" in lines and "# skipped 0" in lines
            and "# todo 0" in lines, "missing web tests")
    return cases


def evm_tests(directory, env, files):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    endpoint = f"127.0.0.1:{port}"
    proc = subprocess.Popen(["node", "node_modules/ganache/dist/node/cli.js",
                             "--server.host", "127.0.0.1", "--server.port", str(port),
                             "--wallet.deterministic", "--chain.hardfork", "shanghai"],
                            env=env, cwd=directory, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(150):
            require(proc.poll() is None, "local EVM not available")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            raise Rejected("local EVM timeout")
        xml = run(directory, ["deno", "test", "--no-check", "--no-prompt", "--frozen",
                              "--allow-read=contracts/eco-label-evm", "--allow-env",
                              "--allow-net=" + endpoint, "--reporter=junit", *files],
                  dict(env, ECO_LABEL_EVM_TEST_RPC_URL="http://" + endpoint), output=True)
        return deno_results(xml, files)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def prepare_contract(directory, env, base):
    contract = directory / "contracts/eco-label"
    release = contract / "releases/unified-myfish-v1-20260813-r3"
    frozen = release / "unified-registry"
    unified = contract / "unified-registry"
    for entry in (release / "SHA256SUMS").read_text().splitlines():
        digest, name = entry.split()
        require(hashlib.sha256((release / name).read_bytes()).hexdigest() == digest,
                "frozen artifact mismatch")
    source = unified / "assembly/index.ts"
    dist = unified / "dist"
    dist.mkdir()
    artifacts = frozen
    if source.read_bytes() != (frozen / "index.ts").read_bytes():
        build = directory.parent / "candidate"
        (build / "assembly").mkdir(parents=True)
        (build / "config").mkdir()
        for name in ("package.json", "tsconfig.json", "config/myfish.js"):
            original = blob_bytes(base["contracts/eco-label/unified-registry/" + name][1])
            require((unified / name).read_bytes() == original, "contract build inputs changed")
            (build / name).write_bytes(original)
        shutil.copyfile(source, build / "assembly/index.ts")
        run(build, ["npm", "install", "--ignore-scripts", "--no-package-lock",
                    "--no-audit", "--no-fund"], env)
        run(build, ["node_modules/.bin/myfish", "compile"], env)
        artifacts = build / "dist"
        require((artifacts / "index.abi").read_bytes() == (frozen / "index.abi").read_bytes(),
                "candidate ABI changed")
        require((artifacts / "index.wasc").stat().st_size > 0, "empty candidate contract")
        print("rebuilt candidate; ABI matches frozen release", flush=True)
    for name in ("index.abi", "index.wasc"):
        shutil.copyfile(artifacts / name, dist / name)


def suite(directory, names, env, base):
    prepare_contract(directory, env, base)
    run(directory, ["deno", "run", "--frozen", "--no-prompt", "--allow-read=.",
                    "--allow-env", "--allow-write=contracts/eco-label-evm/dist",
                    "--allow-net=help-static-aliyun-doc.aliyuncs.com",
                    "contracts/eco-label-evm/scripts/build.ts"], env)
    deno = sorted(p for p in names if is_test(p) and p.endswith(".ts"))
    evm = [p for p in deno if p.startswith("contracts/eco-label-evm/test/")]
    regular = sorted(set(deno) - set(evm))
    require(regular and evm, "Deno suites missing")
    xml = run(directory, ["deno", "test", "--no-prompt", "--frozen", "--allow-env",
                          "--allow-read=.,../eddl-platform", "--reporter=junit", *regular],
              env, output=True)
    results = deno_results(xml, regular, live=True)
    print("Deno", sum(results.values()), "passed; only controlled TCS excluded", flush=True)
    evm_cases = evm_tests(directory, env, evm)
    print("local EVM", sum(evm_cases.values()), flush=True)
    results.update(evm_cases)
    web = directory / "web"
    run(web, ["pnpm", "install", "--ignore-scripts", "--frozen-lockfile"], env)
    run(web, ["pnpm", "run", "build"], env)
    sites = sorted(p for p in names if p.startswith("web/") and p.endswith(".test.mjs"))
    require(sites, "web suite missing")
    for file in sites:
        tap = run(web, ["node", "--test", "--test-reporter=tap", file[4:]], env, output=True)
        results.update(web_results(tap, file))
    print("all passed", sum(results.values()), flush=True)
    return results


def compare(expected, actual):
    require(expected and not expected - actual, "test names, files or multiplicity lost")


def core(base, head):
    baseline = tree(oid(base))
    counts = []
    for rev in (base, head):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            directory = root / "checkout"
            names = tree(oid(rev))
            require(all(names.get(n) == entry for n, entry in baseline.items()
                        if n.startswith(RELEASES)), "frozen release mismatch")
            for name, (mode, obj) in names.items():
                require(mode in ("100644", "100755") and not name.startswith("/")
                        and ".." not in Path(name).parts, "nonregular input")
                dest = directory / name
                dest.parent.mkdir(exist_ok=True, parents=True)
                dest.write_bytes(blob_bytes(obj))
                if mode == "100755":
                    dest.chmod(0o755)
            env = {"HOME": td, "PATH": os.environ["PATH"], "CI": "true", "NO_COLOR": "1",
                   "DENO_DIR": str(root / "cache"), "DENO_NO_UPDATE_CHECK": "1"}
            print("isolated revision", rev, flush=True)
            counts.append(suite(directory, names, env, baseline))
    compare(*counts)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["history"]:
            history()
        elif len(sys.argv) == 4 and sys.argv[1] == "core":
            core(*sys.argv[2:])
        else:
            raise Rejected("usage: history | core BASE HEAD")
    except Rejected as problem:
        sys.exit(str(problem))
    except Exception as problem:
        sys.exit("incomplete guard evidence: " + type(problem).__name__)
