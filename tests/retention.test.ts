import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SkillStore } from "../src/store.ts";
import {
  candidate,
  document,
  useEvidence,
  validation,
  applyIndependentWorks,
} from "./fixtures.ts";

const DAY = 86_400_000;
const START = Date.parse("2026-01-01T00:00:00Z");
async function fixture(t: test.TestContext) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "pi-skills-retention-")),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, "work");
  await fs.mkdir(cwd);
  let day = 0;
  const now = () => new Date(START + day * DAY);
  const store = new SkillStore(path.join(root, "agent"), now);
  const task = (id: string) => ({
    sessionId: "session",
    requestId: id,
    startedAt: now().toISOString(),
  });
  const skill = await store.capture(candidate, cwd, document, task("capture"));
  const promote = async () => {
    day = 1;
    await store.validate(skill.id, cwd, validation, "session");
    return applyIndependentWorks(store, skill.id, cwd, task);
  };
  return {
    cwd,
    store,
    skill,
    task,
    promote,
    advance: (n: number) => {
      day = n;
    },
  };
}

test("one successful follow-up and validation do not justify promotion", async (t) => {
  const f = await fixture(t);
  f.advance(1);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  await f.store.recordUse(f.skill.id, f.cwd, useEvidence, f.task("followup"));
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
});

test("historically activated generated skills are not immortal", async (t) => {
  const f = await fixture(t);
  // Seed a valid v0.3 active record without inventing newer promotion evidence.
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  const metadataFile = f.store.catalogPath(f.cwd, "project");
  const metadata = JSON.parse(await fs.readFile(metadataFile, "utf8"));
  const saved = metadata.skills[0];
  saved.status = "active";
  saved.activeRevision = 1;
  saved.learning.everActivated = true;
  saved.events.push({
    at: new Date(START).toISOString(),
    kind: "activate",
    reason: "Historical activation.",
  });
  await fs.writeFile(metadataFile, JSON.stringify(metadata));
  // Publication is generated exactly as the installed version rendered it.
  const { renderSkill } = await import("../src/lifecycle.ts");
  await fs.writeFile(
    f.store.skillPath(saved, f.cwd),
    renderSkill(saved, saved.revisions[0]),
  );
  await fs.unlink(f.store.candidatePath(saved, f.cwd));
  f.advance(89);
  await f.store.draft(
    f.skill.id,
    f.cwd,
    { ...document, description: "Updated historical procedure description." },
    f.task("edit-only"),
  );
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  f.advance(90);
  await f.store.maintain(f.cwd);
  assert.equal((await f.store.get(f.skill.id, f.cwd)).status, "dormant");
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
  f.advance(180);
  await f.store.maintain(f.cwd);
  assert.equal((await f.store.get(f.skill.id, f.cwd)).status, "archived");
  f.advance(270);
  assert.deepEqual((await f.store.maintain(f.cwd)).deleted, [f.skill.id]);
});

test("follow-ups in the same underlying work count once, even across sessions", async (t) => {
  const f = await fixture(t);
  f.advance(1);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  for (let i = 0; i < 4; i++)
    await f.store.recordUse(
      f.skill.id,
      f.cwd,
      { ...useEvidence, workId: i % 2 ? " SAME-WORK " : "same-work" },
      { ...f.task(`followup-${i}`), sessionId: `session-${i}` },
    );
  assert.equal((await f.store.get(f.skill.id, f.cwd)).status, "validated");
  for (const workId of ["second-work", "third-work"])
    await f.store.recordUse(
      f.skill.id,
      f.cwd,
      { ...useEvidence, workId },
      f.task(workId),
    );
  assert.equal((await f.store.get(f.skill.id, f.cwd)).status, "active");
});

test("origin work, failed applications and legacy reports do not satisfy the three-work gate", async (t) => {
  const f = await fixture(t);
  f.advance(1);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  const reports = [
    { ...useEvidence, workId: "original-crash-investigation" },
    { ...useEvidence, workId: "failed-work", outcome: "failed" as const },
    useEvidence,
  ];
  for (const [i, use] of reports.entries())
    await f.store.recordUse(f.skill.id, f.cwd, use, f.task(`request-${i}`));
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
});

test("three successful works need concrete promotion review as well as validation", async (t) => {
  const f = await fixture(t);
  f.advance(1);
  await applyIndependentWorks(f.store, f.skill.id, f.cwd, f.task);
  const { promotionReview: _review, ...withoutReview } = validation;
  await f.store.validate(f.skill.id, f.cwd, withoutReview, "session");
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
  await assert.rejects(
    f.store.validate(
      f.skill.id,
      f.cwd,
      {
        ...validation,
        promotionReview: {
          ...validation.promotionReview!,
          additionalValue: " ",
        },
      },
      "session",
    ),
    /Blank text/,
  );
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  assert.equal((await f.store.get(f.skill.id, f.cwd)).status, "active");
});

test("a request cannot relabel the same application to manufacture independent work", async (t) => {
  const f = await fixture(t);
  f.advance(1);
  const task = f.task("request");
  await f.store.recordUse(
    f.skill.id,
    f.cwd,
    { ...useEvidence, workId: "same-work" },
    task,
  );
  await assert.rejects(
    f.store.recordUse(
      f.skill.id,
      f.cwd,
      { ...useEvidence, workId: "new-work" },
      task,
    ),
    /work identity/,
  );
});

test("new draft versions need their own three-work evidence", async (t) => {
  const f = await fixture(t);
  f.advance(1);
  await applyIndependentWorks(f.store, f.skill.id, f.cwd, f.task);
  await f.store.draft(
    f.skill.id,
    f.cwd,
    { ...document, steps: ["New artifact verification procedure."] },
    f.task("edit"),
  );
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
  await f.store.recordUse(
    f.skill.id,
    f.cwd,
    { ...useEvidence, workId: "new-version-work" },
    f.task("new-version-work"),
  );
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
});

test("exact inactivity boundaries demote and archive without read or validation renewal", async (t) => {
  const f = await fixture(t);
  await f.promote();
  f.advance(90.999);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  assert.deepEqual((await f.store.maintain(f.cwd)).demoted, []);
  f.advance(91);
  assert.deepEqual((await f.store.maintain(f.cwd)).demoted, [f.skill.id]);
  const dormant = await f.store.get(f.skill.id, f.cwd);
  assert.equal(dormant.status, "dormant");
  assert.ok(await fs.stat(f.store.candidatePath(dormant, f.cwd)));
  await assert.rejects(fs.stat(f.store.skillPath(dormant, f.cwd)), {
    code: "ENOENT",
  });
  assert.equal(
    (await f.store.search(f.cwd, "symbolicate", 10, true))[0]?.status,
    "dormant",
  );
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
  f.advance(181);
  assert.deepEqual((await f.store.maintain(f.cwd)).archived, [f.skill.id]);
  assert.equal((await f.store.get(f.skill.id, f.cwd)).status, "archived");
  assert.deepEqual(await f.store.search(f.cwd, "symbolicate"), []);
  f.advance(270.999);
  assert.deepEqual((await f.store.maintain(f.cwd)).deleted, []);
  f.advance(271);
  assert.deepEqual((await f.store.maintain(f.cwd)).deleted, [f.skill.id]);
});

test("dormant re-promotion needs three fresh works and fresh validation; a second idle cycle still demotes", async (t) => {
  const f = await fixture(t);
  await f.promote();
  f.advance(91);
  await f.store.maintain(f.cwd);
  for (const workId of ["new-one", "new-two", "new-three"])
    await f.store.recordUse(
      f.skill.id,
      f.cwd,
      { ...useEvidence, workId },
      f.task(workId),
    );
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  assert.equal((await f.store.get(f.skill.id, f.cwd)).status, "active");
  f.advance(181);
  assert.deepEqual((await f.store.maintain(f.cwd)).demoted, [f.skill.id]);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
});

test("continuing pre-demotion work cannot manufacture three fresh works for re-promotion", async (t) => {
  const f = await fixture(t);
  const active = await f.promote();
  f.advance(91);
  await f.store.maintain(f.cwd);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  for (const [i, use] of active.learning!.uses.entries())
    await f.store.recordUse(
      f.skill.id,
      f.cwd,
      { ...useEvidence, workId: use.workId },
      f.task(`continuation-${i}`),
    );
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
});

test("direct writes cannot bypass overdue demotion by skipping maintenance", async (t) => {
  const f = await fixture(t);
  await f.promote();
  f.advance(91);
  await f.store.validate(f.skill.id, f.cwd, validation, "session");
  assert.deepEqual(await f.store.discoveryPaths(f.cwd), []);
  assert.equal(
    (await f.store.get(f.skill.id, f.cwd)).learning?.demotedAt,
    new Date(START + 91 * DAY).toISOString(),
  );
});

test("actual failed application renews activity, but duplicate reports do not", async (t) => {
  const f = await fixture(t);
  await f.promote();
  f.advance(80);
  const task = f.task("actual-attempt");
  const use = {
    ...useEvidence,
    workId: "actual-attempt",
    outcome: "failed" as const,
  };
  await f.store.recordUse(f.skill.id, f.cwd, use, task);
  f.advance(169);
  await f.store.recordUse(f.skill.id, f.cwd, use, task);
  assert.deepEqual((await f.store.maintain(f.cwd)).demoted, []);
  f.advance(170);
  assert.deepEqual((await f.store.maintain(f.cwd)).demoted, [f.skill.id]);
});

test("late access catches up to deletion and preserves unrelated auxiliary files", async (t) => {
  const f = await fixture(t);
  const active = await f.promote();
  const helper = path.join(
    path.dirname(f.store.skillPath(active, f.cwd)),
    "helper.sh",
  );
  await fs.writeFile(helper, "User-owned helper.");
  f.advance(1000);
  assert.deepEqual((await f.store.maintain(f.cwd)).deleted, [f.skill.id]);
  assert.equal(await fs.readFile(helper, "utf8"), "User-owned helper.");
  assert.deepEqual(await f.store.list(f.cwd), []);
});

test("hand-edited generated active files are protected at demotion and deletion", async (t) => {
  const f = await fixture(t);
  const active = await f.promote();
  const file = f.store.skillPath(active, f.cwd);
  const edited = `${await fs.readFile(file, "utf8")}\nManual change.\n`;
  await fs.writeFile(file, edited);
  for (const day of [91, 181, 271]) {
    f.advance(day);
    const result = await f.store.maintain(f.cwd);
    assert.equal(result.protected[0]?.id, active.id);
    assert.deepEqual(result.deleted, []);
    assert.equal(await fs.readFile(file, "utf8"), edited);
  }
});

for (const layout of ["symlink", "manual-candidate"] as const) {
  test(`retention protects ${layout} data even for historically active skills`, async (t) => {
    const f = await fixture(t);
    const active = await f.promote();
    const file = f.store.skillPath(active, f.cwd);
    const outside = path.join(f.cwd, "outside.txt");
    await fs.writeFile(outside, "External content.");
    if (layout === "symlink") {
      await fs.unlink(file);
      await fs.symlink(outside, file);
    } else
      await fs.writeFile(
        f.store.candidatePath(active, f.cwd),
        "Manual candidate.",
      );
    f.advance(271);
    const result = await f.store.maintain(f.cwd);
    assert.deepEqual(result.deleted, []);
    assert.equal(result.protected[0]?.id, active.id);
    assert.equal(await fs.readFile(outside, "utf8"), "External content.");
  });
}

test("demotion projection failures restore exact active files and metadata", async (t) => {
  const f = await fixture(t);
  const active = await f.promote();
  const metadata = await fs.readFile(f.store.catalogPath(f.cwd, "project"));
  const file = f.store.skillPath(active, f.cwd);
  const before = await fs.readFile(file);
  const rename = fs.rename;
  t.mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
    if (String(args[1]) === f.store.candidatePath(active, f.cwd))
      throw new Error("Injected demotion failure.");
    return rename(...args);
  });
  f.advance(91);
  await assert.rejects(f.store.maintain(f.cwd), /Injected demotion failure/);
  assert.deepEqual(await fs.readFile(file), before);
  assert.deepEqual(
    await fs.readFile(f.store.catalogPath(f.cwd, "project")),
    metadata,
  );
  await assert.rejects(fs.stat(f.store.candidatePath(active, f.cwd)), {
    code: "ENOENT",
  });
});
