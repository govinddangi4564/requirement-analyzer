import { z } from "zod";
import { normalizePriority } from "./analysis.js";

const PrioritySchema = z.preprocess(normalizePriority, z.enum(["Must", "Should", "Could", "Won't"]));

const AcceptanceCriterionInputSchema = z.preprocess((val) => {
  if (typeof val === "string") {
    const text = val.trim();
    const gwt = text.match(/given\s+(.+?)[,;]?\s+when\s+(.+?)[,;]?\s+then\s+(.+)/i);
    if (gwt) {
      return { given: gwt[1].trim(), when: gwt[2].trim(), then: gwt[3].trim() };
    }
    return { given: "the user has access", when: text || "action is performed", then: "expected behavior occurs" };
  }
  return val;
}, z.object({
  given: z.string().trim().min(1),
  when: z.string().trim().min(1),
  then: z.string().trim().min(1),
}));

export const BacklogTaskInputSchema = z.object({
  id: z.string().trim().optional(),
  title: z.string().trim().min(1),
  description: z.string().optional().default(""),
  estimateHours: z.coerce.number().min(0).max(500).optional().default(2),
  ownerRole: z.string().trim().optional().default("Engineer"),
  status: z.enum(["todo", "in_progress", "done"]).optional().default("todo"),
});

export const BacklogStoryInputSchema = z.object({
  id: z.string().trim().optional(),
  title: z.string().trim().min(1),
  asA: z.string().trim().min(1),
  iWant: z.string().trim().min(1),
  soThat: z.string().trim().min(1),
  acceptanceCriteria: z.array(AcceptanceCriterionInputSchema).default([]),
  storyPoints: z.coerce.number().min(0).max(100).default(3),
  priority: PrioritySchema.optional().default("Must"),
  linkedFeatureId: z.string().trim().nullable().optional().default(null),
  linkedPhaseOrder: z.coerce.number().int().min(0).default(1),
  linkedPhaseName: z.string().trim().optional().default(""),
  dependencies: z.array(z.string().trim()).optional().default([]),
  tasks: z.array(BacklogTaskInputSchema).optional().default([]),
  status: z.enum(["todo", "in_progress", "done"]).optional().default("todo"),
  position: z.coerce.number().int().min(0).optional(),
});

export const EpicPlanSchema = z.object({
  epics: z
    .array(
      z.object({
        id: z.string().trim().optional(),
        title: z.string().trim().min(1),
        description: z.string().optional().default(""),
        priority: PrioritySchema.optional().default("Must"),
        linkedFeatureIds: z.array(z.string().trim()).optional().default([]),
        linkedPhaseOrder: z.coerce.number().int().min(0).optional().default(1),
      })
    )
    .min(1),
});

export const EpicStoriesResponseSchema = z.object({
  stories: z.array(BacklogStoryInputSchema).min(1),
});

export function normalizeAndComputeBacklog(epicsInput = [], milestonePhases = []) {
  const phaseByOrder = new Map(
    (Array.isArray(milestonePhases) ? milestonePhases : []).map((p) => [
      Number(p.order || 0),
      String(p.name || `Phase ${p.order}`),
    ])
  );

  let storySeq = 1;
  let taskSeq = 1;

  const normalizedEpics = epicsInput.map((epic, epicIdx) => {
    const epicId = epic.id && /^EP-\d+/i.test(epic.id) ? epic.id : `EP-${String(epicIdx + 1).padStart(3, "0")}`;
    const stories = (epic.stories || []).map((story, storyIdx) => {
      const storyId =
        story.id && /^US-\d+/i.test(story.id)
          ? story.id
          : `US-${String(storySeq).padStart(3, "0")}`;
      storySeq += 1;

      const phaseOrder = Number(story.linkedPhaseOrder ?? epic.linkedPhaseOrder ?? 1);
      const resolvedPhaseName =
        story.linkedPhaseName?.trim() ||
        phaseByOrder.get(phaseOrder) ||
        (phaseOrder === 0 ? "Kickoff / Unassigned" : `Phase ${phaseOrder}`);

      const tasks = (story.tasks || []).map((task) => {
        const taskId =
          task.id && /^TK-\d+/i.test(task.id)
            ? task.id
            : `TK-${String(taskSeq).padStart(3, "0")}`;
        taskSeq += 1;
        return {
          id: taskId,
          title: String(task.title || "").trim(),
          description: String(task.description || ""),
          estimateHours: Math.max(0, Number(task.estimateHours ?? 2) || 0),
          ownerRole: String(task.ownerRole || "Engineer").trim() || "Engineer",
          status: ["todo", "in_progress", "done"].includes(task.status) ? task.status : "todo",
        };
      });

      return {
        id: storyId,
        title: String(story.title || "").trim(),
        asA: String(story.asA || "User").trim(),
        iWant: String(story.iWant || "").trim(),
        soThat: String(story.soThat || "").trim(),
        acceptanceCriteria: Array.isArray(story.acceptanceCriteria) ? story.acceptanceCriteria : [],
        storyPoints: Math.max(0, Number(story.storyPoints ?? 0) || 0),
        priority: story.priority || "Must",
        linkedFeatureId: story.linkedFeatureId ?? null,
        linkedPhaseOrder: phaseOrder,
        linkedPhaseName: resolvedPhaseName,
        dependencies: Array.isArray(story.dependencies) ? story.dependencies : [],
        tasks,
        status: ["todo", "in_progress", "done"].includes(story.status) ? story.status : "todo",
        position: typeof story.position === "number" ? story.position : storyIdx,
      };
    });

    return {
      id: epicId,
      title: String(epic.title || "").trim(),
      description: String(epic.description || ""),
      priority: epic.priority || "Must",
      linkedFeatureIds: Array.isArray(epic.linkedFeatureIds) ? epic.linkedFeatureIds : [],
      linkedPhaseOrder: Number(epic.linkedPhaseOrder ?? 1),
      stories,
    };
  });

  return {
    epics: normalizedEpics,
    totals: computeBacklogTotals(normalizedEpics),
  };
}

export function computeBacklogTotals(epics = []) {
  let totalStories = 0;
  let totalTasks = 0;
  let totalStoryPoints = 0;
  let totalEstimateHours = 0;

  const pointsByEpic = [];
  const phaseMap = new Map();
  const priorityMap = new Map([
    ["Must", { priority: "Must", storyCount: 0, storyPoints: 0 }],
    ["Should", { priority: "Should", storyCount: 0, storyPoints: 0 }],
    ["Could", { priority: "Could", storyCount: 0, storyPoints: 0 }],
    ["Won't", { priority: "Won't", storyCount: 0, storyPoints: 0 }],
  ]);

  for (const epic of epics) {
    let epicPoints = 0;
    const stories = Array.isArray(epic.stories) ? epic.stories : [];
    for (const story of stories) {
      const pts = Number(story.storyPoints || 0);
      const tasks = Array.isArray(story.tasks) ? story.tasks : [];

      totalStories += 1;
      totalTasks += tasks.length;
      totalStoryPoints += pts;
      epicPoints += pts;
      for (const task of tasks) {
        totalEstimateHours += Number(task.estimateHours || 0);
      }

      const phaseOrder = Number(story.linkedPhaseOrder ?? 1);
      const phaseName = String(story.linkedPhaseName || `Phase ${phaseOrder}`);
      if (!phaseMap.has(phaseOrder)) {
        phaseMap.set(phaseOrder, {
          phaseOrder,
          phaseName,
          storyCount: 0,
          storyPoints: 0,
        });
      }
      const phaseBucket = phaseMap.get(phaseOrder);
      phaseBucket.storyCount += 1;
      phaseBucket.storyPoints += pts;

      const prio = priorityMap.has(story.priority) ? story.priority : "Must";
      const prioBucket = priorityMap.get(prio);
      prioBucket.storyCount += 1;
      prioBucket.storyPoints += pts;
    }

    pointsByEpic.push({
      epicId: epic.id,
      epicTitle: epic.title,
      storyCount: stories.length,
      storyPoints: epicPoints,
    });
  }

  const pointsByPhase = Array.from(phaseMap.values()).sort((a, b) => a.phaseOrder - b.phaseOrder);
  const prioritySplit = Array.from(priorityMap.values());

  return {
    totalEpics: epics.length,
    totalStories,
    totalTasks,
    totalStoryPoints,
    totalEstimateHours: Math.round(totalEstimateHours * 10) / 10,
    pointsByEpic,
    pointsByPhase,
    prioritySplit,
  };
}
