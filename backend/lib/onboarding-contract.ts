/**
 * Canonical onboarding progress payload builder & defensive normalizer.
 * Aligns backend `/api/v1/onboarding` & `/api/v1/onboarding/$step` responses
 * with `OnboardingProgressData` in `backend/services/dataPlatform.ts` and
 * `frontend/features/Cadet/CadetOnboardingCard.tsx`.
 */

export type OnboardingStepId =
  | "profile_completed"
  | "contact_verified"
  | "documents_verified"
  | "declaration_accepted"
  | "orientation_completed";

export interface OnboardingChecklistStep {
  id: OnboardingStepId;
  name: string;
  description: string;
  completed: boolean;
  required: boolean;
}

export interface OnboardingFlagsInput {
  profile_completed?: boolean | null;
  contact_verified?: boolean | null;
  documents_verified?: boolean | null;
  declaration_accepted?: boolean | null;
  orientation_completed?: boolean | null;
  onboarding_completed?: boolean | null;
}

export interface CanonicalOnboardingData {
  cadetId: string;
  accountStatus: string;
  isComplete: boolean;
  completedStepsCount: number;
  totalStepsCount: number;
  progressPercentage: number;
  checklist: OnboardingChecklistStep[];
  nextStep: OnboardingChecklistStep | null;
  updatedAt?: string;
}

export const ONBOARDING_STEPS: ReadonlyArray<{
  id: OnboardingStepId;
  camelKey:
    | "profileCompleted"
    | "contactVerified"
    | "documentsVerified"
    | "declarationAccepted"
    | "orientationCompleted";
  name: string;
  description: string;
  defaultCompleted: boolean;
}> = [
  {
    id: "profile_completed",
    camelKey: "profileCompleted",
    name: "Complete Personal Profile",
    description: "Confirm SBU roll number, course, blood group, and uniform sizes.",
    defaultCompleted: false,
  },
  {
    id: "contact_verified",
    camelKey: "contactVerified",
    name: "Verify Contact Details",
    description: "Confirm active email or mobile via 6-digit OTP.",
    defaultCompleted: true,
  },
  {
    id: "documents_verified",
    camelKey: "documentsVerified",
    name: "Verify Induction Documents",
    description: "Aadhaar, bank passbook, medical certificate, and parent consent.",
    defaultCompleted: true,
  },
  {
    id: "declaration_accepted",
    camelKey: "declarationAccepted",
    name: "Accept Cadet Declaration",
    description: "Acknowledge battalion discipline and 75% attendance requirement.",
    defaultCompleted: false,
  },
  {
    id: "orientation_completed",
    camelKey: "orientationCompleted",
    name: "Complete Unit Orientation",
    description: "Review parade timings, drill standards, and reporting venue.",
    defaultCompleted: false,
  },
];

export function buildOnboardingPayload(input: {
  cadetId: string;
  state?: OnboardingFlagsInput | null;
  accountStatus?: string | null;
  updatedAt?: string | null;
}): CanonicalOnboardingData {
  const state = input.state ?? {};
  const checklist: OnboardingChecklistStep[] = ONBOARDING_STEPS.map((def) => ({
    id: def.id,
    name: def.name,
    description: def.description,
    completed: Boolean(state[def.id] ?? def.defaultCompleted),
    required: true,
  }));

  const completedStepsCount = checklist.filter((s) => s.completed).length;
  const totalStepsCount = checklist.length;
  const isComplete = completedStepsCount === totalStepsCount;
  const progressPercentage = Math.round((completedStepsCount / totalStepsCount) * 100);
  const nextStep = checklist.find((s) => !s.completed) ?? null;

  return {
    cadetId: input.cadetId,
    accountStatus: input.accountStatus || (isComplete ? "ACTIVE" : "PENDING_ONBOARDING"),
    isComplete,
    completedStepsCount,
    totalStepsCount,
    progressPercentage,
    checklist,
    nextStep,
    updatedAt: input.updatedAt ?? undefined,
  };
}

/**
 * Normalizes either the canonical array payload or legacy object checklist
 * shapes cleanly on the client so runtime mismatches can never throw.
 */
export function normalizeOnboardingPayload(raw: unknown): CanonicalOnboardingData | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;

  if (Array.isArray(record.checklist)) {
    const checklist: OnboardingChecklistStep[] = record.checklist
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => ({
        id: String(item.id || "profile_completed") as OnboardingStepId,
        name: String(item.name || item.title || item.id || "Step"),
        description: String(item.description || ""),
        completed: Boolean(item.completed),
        required: item.required !== false,
      }));
    const completedStepsCount =
      typeof record.completedStepsCount === "number"
        ? record.completedStepsCount
        : checklist.filter((s) => s.completed).length;
    const totalStepsCount =
      typeof record.totalStepsCount === "number" ? record.totalStepsCount : checklist.length;
    const isComplete =
      typeof record.isComplete === "boolean"
        ? record.isComplete
        : totalStepsCount > 0 && completedStepsCount === totalStepsCount;
    const progressPercentage =
      typeof record.progressPercentage === "number"
        ? record.progressPercentage
        : totalStepsCount > 0
          ? Math.round((completedStepsCount / totalStepsCount) * 100)
          : 0;
    const nextStep =
      record.nextStep && typeof record.nextStep === "object"
        ? (() => {
            const ns = record.nextStep as Record<string, unknown>;
            return {
              id: String(ns.id || ns.step || "profile_completed") as OnboardingStepId,
              name: String(ns.name || ns.title || "Next step"),
              description: String(ns.description || ""),
              completed: Boolean(ns.completed),
              required: ns.required !== false,
            };
          })()
        : (checklist.find((s) => !s.completed) ?? null);

    return {
      cadetId: String(record.cadetId || ""),
      accountStatus: String(record.accountStatus || (isComplete ? "ACTIVE" : "PENDING_ONBOARDING")),
      isComplete,
      completedStepsCount,
      totalStepsCount,
      progressPercentage,
      checklist,
      nextStep,
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : undefined,
    };
  }

  // Legacy object checklist fallback ({ profileCompleted, ... })
  if (record.checklist && typeof record.checklist === "object") {
    const legacy = record.checklist as Record<string, unknown>;
    const flags: OnboardingFlagsInput = {};
    for (const def of ONBOARDING_STEPS) {
      if (typeof legacy[def.camelKey] === "boolean")
        flags[def.id] = legacy[def.camelKey] as boolean;
      else if (typeof legacy[def.id] === "boolean") flags[def.id] = legacy[def.id] as boolean;
    }
    return buildOnboardingPayload({
      cadetId: String(record.cadetId || ""),
      state: flags,
      accountStatus: typeof record.accountStatus === "string" ? record.accountStatus : undefined,
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : undefined,
    });
  }

  return null;
}
