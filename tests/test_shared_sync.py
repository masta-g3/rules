import json
import os
import re
import shutil
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PI_ONLY = re.compile(r"^<!-- pi-only -->\n.*?^<!-- /pi-only -->(?:\n\n?|\Z)", re.M | re.S)


class SharedSyncTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.repo = root / "repo"
        self.repo.mkdir()
        for name in ("sync-prompts.sh", "AGENTS.md"):
            shutil.copy2(REPO / name, self.repo / name)
        for name in ("bin", "prompts", "skills", "pi", "agents", "extensions", "statusline"):
            if (REPO / name).exists():
                shutil.copytree(REPO / name, self.repo / name)
        self.home = root / "home"
        self.home.mkdir()
        self.env = {**os.environ, "HOME": str(self.home), "CODEX_HOME": str(self.home / ".codex")}
        self.shared = self.home / ".agents/skills"
        self.claude = self.home / ".claude/skills"

    def sync(self, success=True):
        result = subprocess.run([str(self.repo / "sync-prompts.sh"), "--silent"],
                                cwd=self.repo, env=self.env, capture_output=True, text=True)
        if success:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
        return result

    def test_shared_install_and_native_formats(self):
        for _ in range(2):
            self.sync()
            for source in (self.repo / "skills").iterdir():
                if not source.is_dir() or source.name.startswith("."):
                    continue
                self.assertTrue((self.shared / source.name).is_dir())
                link = self.claude / source.name
                self.assertTrue(link.is_symlink())
                self.assertEqual(link.resolve(), (self.shared / source.name).resolve())
                for root in (".cursor", ".codex", ".pi/agent"):
                    self.assertFalse((self.home / root / "skills" / source.name).exists())
            self.assertTrue((self.shared / "_lib/features_yaml.sh").is_file())
            self.assertFalse((self.shared / "workflow-orchestrator").exists())
            self.assertTrue((self.home / ".pi/agent/skills/workflow-orchestrator/SKILL.md").is_file())
            self.assertFalse((self.claude / "workflow-orchestrator").exists())

            template = (self.repo / "prompts/AGENTS.md").read_text()
            self.assertEqual((self.home / ".pi/agent/AGENTS.md").read_text(), template)
            portable = PI_ONLY.sub("", template)
            for path in (".claude/CLAUDE.md", ".codex/AGENTS.md"):
                self.assertEqual((self.home / path).read_text(), portable)
            rule = (self.home / ".cursor/rules/rules.mdc").read_text()
            self.assertEqual(rule, "---\nalwaysApply: true\n---\n\n" + portable)
            self.assertFalse((self.home / ".cursor/AGENTS.md").exists())

            codex_prompt = self.home / ".codex/skills/answer-style"
            cursor_prompt = self.home / ".cursor/skills/answer-style"
            self.assertTrue(cursor_prompt.is_symlink())
            self.assertEqual(cursor_prompt.resolve(), codex_prompt.resolve())
            self.assertIn("allow_implicit_invocation: false", (codex_prompt / "agents/openai.yaml").read_text())
            self.assertFalse((self.shared / "answer-style").exists())
            for path in (".claude/commands/answer-style.md", ".pi/agent/prompts/answer-style.md"):
                self.assertEqual((self.home / path).read_text(), (self.repo / "prompts/answer-style.md").read_text())

            for name in ("code-critic", "plan-critic", "docs-critic", "frontend-designer", "second-opinion"):
                agent = tomllib.loads((self.home / f".codex/agents/{name}.toml").read_text())
                self.assertEqual(agent["name"], name)
                body = (self.repo / f"agents/{name}.md").read_text().split("---", 2)[2].strip()
                self.assertEqual(agent["developer_instructions"], body)
                self.assertNotIn("model", agent)
                if name != "second-opinion":
                    self.assertEqual(agent["sandbox_mode"], "read-only")
                    self.assertIn("readonly: true", (self.home / f".cursor/agents/{name}.md").read_text())
            self.assertFalse((self.home / ".codex/config.toml").exists())

    def test_pi_tools_stay_out_of_other_harnesses(self):
        self.sync()
        runtime = (self.repo / "extensions/workflow-runtime/index.ts").read_text()
        tools = set(re.findall(r'registerTool\(\{\s*name: "(\w+)"', runtime))
        self.assertIn("set_workflow_step", tools)
        names = re.compile(r"\b(" + "|".join(sorted(tools | {"tmux_subagent", "ask_user_question", "intercom"})) + r")\b", re.I)
        delivered = [self.home / ".claude/CLAUDE.md", self.home / ".codex/AGENTS.md", self.home / ".cursor/rules/rules.mdc"]
        for harness in (".claude", ".codex", ".cursor"):
            delivered += [path for path in (self.home / harness / "agents").iterdir() if not path.name.startswith(".")]
        for path in delivered:
            with self.subTest(path=path):
                self.assertIsNone(names.search(path.read_text()))
                self.assertNotIn("pi-only", path.read_text())
        # Every harness reads the same skills, so there the Pi parts are marked instead of removed.
        for path in self.shared.rglob("*.md"):
            with self.subTest(path=path):
                text = path.read_text()
                self.assertEqual(text, (self.repo / "skills" / path.relative_to(self.shared)).read_text())
                blocks = PI_ONLY.findall(text)
                self.assertLessEqual(len(blocks), 1)
                for block in blocks:
                    self.assertTrue(block.startswith("<!-- pi-only -->\n### Pi only: skip in other tools\n"))
                rest = PI_ONLY.sub("", text)
                self.assertIsNone(names.search(rest))
                self.assertNotIn("pi-only -->", rest)

    def test_broken_pi_marker_stops_before_install(self):
        start, end = "<!-- pi-only -->\n", "<!-- /pi-only -->\n"
        for name in ("prompts/AGENTS.md", "skills/review/SKILL.md"):
            path = self.repo / name
            original = path.read_text()
            for broken in (start, end, start + start + end, "<!-- pi-only-->\nx\n<!-- /pi-only-->\n", start + "x\n<!--/pi-only -->\nshared\n" + start + end):
                with self.subTest(name=name, broken=broken):
                    path.write_text(original + broken)
                    self.assertIn("pi-only marker", self.sync(success=False).stderr)
                    self.assertFalse((self.home / ".claude/CLAUDE.md").exists())
            path.write_text(original)

    def test_closing_marker_may_end_the_file(self):
        template = self.repo / "prompts/AGENTS.md"
        template.write_text("Shared\n\n<!-- pi-only -->\nPi\n<!-- /pi-only -->")
        self.sync()
        self.assertEqual((self.home / ".claude/CLAUDE.md").read_text(), "Shared\n\n")

    def test_migrates_managed_copies_and_preserves_personal_files(self):
        for root in (".claude", ".cursor", ".codex", ".pi/agent"):
            target = self.home / root / "skills"
            source = self.repo / "skills/execute"
            shutil.copytree(source, target / "execute")
            (target / "personal").mkdir()
            (target / "personal/SKILL.md").write_text("personal skill")
            shutil.copytree(self.repo / "pi/skills/workflow-orchestrator", target / "workflow-orchestrator")
            entries = "execute\nworkflow-orchestrator\n" if root == ".cursor" else "execute/SKILL.md\nworkflow-orchestrator/SKILL.md\nworkflow-orchestrator/references/parallel-worktrees.md\n"
            (target / ".rules-manifest-skills").write_text(entries)
        pi_settings = self.home / ".pi/agent/settings.json"
        pi_settings.write_text(json.dumps({"skills": ["~/.claude/skills", "~/.pi/agent/skills", "/personal/skills"], "theme": "keep"}))
        self.sync()
        self.sync()
        for root in (".claude", ".cursor", ".codex", ".pi/agent"):
            self.assertEqual((self.home / root / "skills/personal/SKILL.md").read_text(), "personal skill")
        self.assertTrue((self.claude / "execute").is_symlink())
        for root in (".claude", ".cursor", ".codex"):
            self.assertFalse((self.home / root / "skills/workflow-orchestrator").exists())
        self.assertTrue((self.home / ".pi/agent/skills/workflow-orchestrator/SKILL.md").exists())
        settings = json.loads(pi_settings.read_text())
        self.assertEqual(settings["skills"], ["/personal/skills"])
        self.assertEqual(settings["theme"], "keep")

    def test_python_cache_is_neither_installed_nor_a_conflict(self):
        source = self.repo / "skills/_lib/__pycache__"
        shutil.rmtree(source, ignore_errors=True)
        self.sync()
        installed = self.shared / "_lib/__pycache__"
        for cache in (source, installed):
            cache.mkdir()
            (cache / "helper.pyc").write_text(str(cache))
        (source / "other.pyc").write_text("source only")
        self.sync()
        self.assertEqual((installed / "helper.pyc").read_text(), str(installed))
        self.assertFalse((installed / "other.pyc").exists())
        self.assertNotIn("__pycache__", (self.shared / ".rules-manifest-skills").read_text())

    def test_conflicting_personal_files_stop_before_install(self):
        for location in (".claude/skills/execute/personal.md", ".agents/skills/execute/SKILL.md"):
            with self.subTest(location=location):
                path = self.home / location
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("mine")
                result = self.sync(success=False)
                self.assertIn(str(path), result.stderr)
                self.assertEqual(path.read_text(), "mine")
                self.assertFalse((self.home / ".codex/AGENTS.md").exists())
                path.unlink()
                path.parent.rmdir()

    def test_prunes_removed_skills_prompts_and_agents_without_following_links(self):
        self.sync()
        personal = self.shared / "execute/personal.md"
        personal.write_text("keep")
        shutil.rmtree(self.repo / "skills/execute")
        (self.repo / "prompts/answer-style.md").unlink()
        (self.repo / "agents/code-critic.md").unlink()
        self.sync()
        self.sync()
        self.assertFalse((self.claude / "execute").is_symlink())
        self.assertEqual(personal.read_text(), "keep")
        self.assertFalse((self.shared / "execute/SKILL.md").exists())
        self.assertFalse((self.home / ".cursor/skills/answer-style").is_symlink())
        self.assertFalse((self.home / ".codex/skills/answer-style/SKILL.md").exists())
        self.assertFalse((self.home / ".codex/agents/code-critic.toml").exists())

    def test_refuses_cleanup_through_replaced_directory_symlink(self):
        self.sync()
        outside = self.home / "personal-files"
        outside.mkdir()
        sentinel = outside / "SKILL.md"
        sentinel.write_text("keep")
        shutil.rmtree(self.shared / "execute")
        (self.shared / "execute").symlink_to(outside)
        shutil.rmtree(self.repo / "skills/execute")
        result = self.sync(success=False)
        self.assertIn("Refusing to retire files through symlink", result.stderr)
        self.assertEqual(sentinel.read_text(), "keep")

    def test_empty_personal_directory_blocks_link_before_migration(self):
        target = self.claude / "execute"
        shutil.copytree(self.repo / "skills/execute", target)
        (target / "personal-empty").mkdir()
        (self.claude / ".rules-manifest-skills").write_text("execute/SKILL.md\n")
        result = self.sync(success=False)
        self.assertIn("Personal directory", result.stderr)
        self.assertTrue((target / "SKILL.md").exists())
        self.assertFalse((self.home / ".codex/AGENTS.md").exists())

    def test_codex_home_override(self):
        self.env["CODEX_HOME"] = str(self.home / "codex-profile")
        self.sync()
        self.assertTrue((self.home / "codex-profile/AGENTS.md").is_file())
        self.assertTrue((self.home / "codex-profile/agents/code-critic.toml").is_file())
        self.assertEqual((self.home / ".cursor/skills/answer-style").resolve(), (self.home / "codex-profile/skills/answer-style").resolve())
        self.assertFalse((self.home / ".codex").exists())
