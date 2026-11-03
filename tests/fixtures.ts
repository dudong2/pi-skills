import { randomUUID } from "node:crypto";
import type { SkillStore } from "../src/store.ts";
import {
  consider,
  draft,
  validate,
  type Candidate,
  type Skill,
  type SkillDocument,
  type Validation,
} from "../src/lifecycle.ts";
import {
  recordApplication,
  type TaskIdentity,
  type UseEvidence,
} from "../src/learning.ts";

export const candidate: Candidate = {
  name: "inspect-native-crash",
  scope: "project",
  trigger: "non-obvious",
  reuse: "When the same vendor binary crashes in another release.",
  procedure: "Match build IDs, resolve frames and verify source locations.",
  differentiation:
    "Compared the loaded skill index; no matching native symbolication workflow exists.",
  benefit: "Avoid repeating toolchain discovery and incorrect symbol matches.",
  sourceRefs: ["session:example/tool-result/42"],
  relatedSkills: [],
};
export const document: SkillDocument = {
  description:
    "Symbolicate vendor native crashes using matching build IDs. Use for SIGSEGV with stripped frames.",
  whenToUse:
    "A native crash has unresolved frames and matching debug artifacts are available.",
  prerequisites: [
    "Matching debug artifacts and the platform symbolizer are installed.",
  ],
  steps: [
    "Compare build IDs before resolving addresses.",
    "Resolve module-relative frame addresses.",
  ],
  pitfalls: ["Never use symbols from a different release."],
  verification: [
    "Check resolved addresses against the matching binary's source map.",
  ],
  approvalBoundaries:
    "Read-only analysis; request approval before downloading private artifacts.",
};
export const validation: Validation = {
  promotionReview: {
    originWorkId: "original-crash-investigation",
    additionalValue:
      "Avoided mismatched build artifacts in separate release investigations.",
    evidenceRefs: ["fixture:independent-build-investigations"],
    comparedSkills: [
      {
        path: "fixture:available-skill-index",
        comparison:
          "No existing procedure checks vendor build identities before resolving frames.",
      },
    ],
    separateSkillReason:
      "This binary artifact workflow is distinct from generic source-level debugging guidance.",
  },
  environment: "Local fixture binary with known debug symbols.",
  checks: [
    {
      command: "symbolizer --fixture",
      expected: "Known function and line",
      observed: "Known function and line",
      evidenceRef: "session:example/tool-result/43",
      outcome: "pass",
    },
  ],
  limitations:
    "Only the fixture toolchain was exercised; other platforms need revalidation.",
};
export const useEvidence: UseEvidence = {
  sourceRevision: 1,
  reusedSteps: [1],
  adaptations: [],
  outcome: "success",
  evidenceRefs: ["session:followup/result:51"],
};
export const nextTask = (): TaskIdentity => ({
  sessionId: "followup-session",
  requestId: randomUUID(),
  startedAt: new Date().toISOString(),
});
export async function applyIndependentWorks(
  store: SkillStore,
  id: string,
  cwd: string,
  task: (id: string) => TaskIdentity = nextTask,
  evidence: UseEvidence = useEvidence,
) {
  let result: Skill | undefined;
  for (let i = 0; i < 3; i++) {
    const workId = `independent-${randomUUID()}`;
    result = await store.recordUse(
      id,
      cwd,
      { ...evidence, workId },
      task(workId),
    );
  }
  if (!result) throw new Error("Fixture applications missing.");
  return result;
}
export function reusableSkill(project: string) {
  let saved = validate(
    draft(consider(candidate, project), document),
    validation,
    "session-1",
  );
  for (let i = 0; i < 3; i++)
    saved = recordApplication(
      saved,
      { ...useEvidence, workId: `release-investigation-${i}` },
      nextTask(),
      new Date().toISOString(),
    );
  return saved;
}
