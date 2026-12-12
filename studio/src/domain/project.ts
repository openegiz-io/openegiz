import { z } from 'zod';
import { execute } from '../twin/engine';
import { intervals, thresholdSchema } from '../twin/intervals';
import { observationsSchema } from '../twin/traces';
import { blank, blueprintSchema } from '../twin/model';
import {
  checkSize,
  eventSchema,
  MAX_EVENTS,
  labelSchema,
  logSchema,
  MAX_FILE,
  StudioError,
  type LogEvent,
} from './log';
import { lineSchema, generate, exampleLines, bakeryFollowUpLine, type Example } from './examples';
import { derivationSchema } from './telemetry';
import { discover } from './mining';
import { ENGINE, matchesModel, modelSchema, canSimulate, simulate } from './simulation';

const scenarioSchema = z.object({
  id: labelSchema,
  name: labelSchema,
  createdAt: z.number().int().nonnegative().max(7258118400000),
  model: modelSchema,
  decision: z.string().max(2000).optional(),
  followUp: z
    .object({
      name: labelSchema,
      events: logSchema,
      derivation: derivationSchema.optional(),
      example: z.literal('bakery-03').optional(),
    })
    .optional(),
});
export type Scenario = z.infer<typeof scenarioSchema>;
const projectSchema = z.object({
  format: z.enum(['openegiz.studio/1', 'openegiz.studio/2', 'openegiz.studio/3']),
  engine: z.literal(ENGINE),
  id: labelSchema,
  name: labelSchema,
  origin: z.enum(['bakery', 'mine', 'csv', 'builder', 'telemetry', 'twin', 'design']),
  // The graph behind a generated log stays fixed while its next draft evolves.
  executed: z
    .object({
      engine: z.enum(['graph-1', 'continuous-1']),
      model: blueprintSchema,
      threshold: thresholdSchema.optional(),
    })
    .strict()
    .refine((e) => (e.engine === 'continuous-1') === !!e.model.clock && (!e.threshold || !!e.model.clock))
    .optional(),
  drawing: blueprintSchema.optional(),
  baseline: blueprintSchema.refine((model) => !!model.clock).optional(),
  observations: observationsSchema.optional(),
  parts: z
    .array(blueprintSchema)
    .max(20)
    .refine(
      (parts) =>
        parts.every((p) => p.blocks.length > 0) && new Set(parts.map((p) => p.name)).size === parts.length,
    )
    .optional(),
  versions: z
    .array(
      z.object({ name: labelSchema, at: z.number().int().min(0).max(7258118400000), model: blueprintSchema }),
    )
    .max(20)
    .optional(),
  file: labelSchema.optional(),
  derivation: derivationSchema.optional(),
  line: lineSchema.optional(),
  events: z.array(eventSchema).max(MAX_EVENTS),
  updatedAt: z.number().int().nonnegative().max(7258118400000),
  scenarios: z.array(scenarioSchema).max(50),
  // The prescribed route can include activities missing from this period.
  reference: z.array(labelSchema).min(1).max(25000).optional(),
  predecessor: z.object({ projectId: labelSchema, scenarioId: labelSchema }).optional(),
});
export type Project = z.infer<typeof projectSchema>;
export type Workspace = Pick<Project, 'id' | 'name' | 'origin' | 'updatedAt'> & { continuous?: boolean };
export function workspaceEntry(project: Project): Workspace {
  const { id, name, origin, updatedAt } = project;
  return { id, name, origin, updatedAt, continuous: !!(project.drawing ?? project.executed?.model)?.clock };
}
export function projectFormat(
  meta: Pick<Project, 'drawing' | 'executed' | 'versions' | 'parts' | 'baseline' | 'observations'>,
): Project['format'] {
  if (
    meta.baseline ||
    meta.observations ||
    meta.drawing?.clock ||
    meta.executed?.model.clock ||
    meta.versions?.some((v) => v.model.clock) ||
    meta.parts?.some((p) => p.clock)
  )
    return 'openegiz.studio/3';
  return meta.drawing || meta.executed || meta.versions || meta.parts
    ? 'openegiz.studio/2'
    : 'openegiz.studio/1';
}
export function newProject(
  name: string,
  origin: Project['origin'],
  events: LogEvent[],
  meta: Pick<Project, 'file' | 'line' | 'derivation' | 'executed' | 'drawing'> = {},
): Project {
  if (origin === 'design') {
    if (!meta.drawing || events.length > 0) throw new StudioError('invalidProject');
  } else checkSize(events);
  if ((origin === 'twin') !== !!meta.executed) throw new StudioError('invalidProject');
  if (!labelSchema.safeParse(name).success) throw new StudioError('invalidProject');
  return {
    format: projectFormat(meta),
    engine: ENGINE,
    id: crypto.randomUUID(),
    name: name.trim(),
    origin,
    events,
    updatedAt: Date.now(),
    scenarios: [],
    ...meta,
  };
}

export function designProject(name: string, model = blank(name.trim())) {
  return newProject(name, 'design', [], { drawing: blueprintSchema.parse(model) });
}

export function exampleProject(kind: Example, name: string) {
  const line = exampleLines[kind];
  const events = generate(line, kind);
  return {
    ...newProject(name, kind, events, { line }),
    reference: line.stages.filter((s) => s.asset !== 'scale' && s.asset !== 'fuel').map((s) => s.name),
  };
}

export function nextPeriod(project: Project, scenario: Scenario, name: string): Project {
  const follow = scenario.followUp;
  if (!follow) throw new StudioError('invalidProject');
  const origin = follow.example ? 'bakery' : follow.derivation ? 'telemetry' : 'csv';
  const base = newProject(name, origin, follow.events, {
    file: follow.name,
    derivation: follow.derivation,
    line: follow.example ? bakeryFollowUpLine() : undefined,
  });
  return {
    ...base,
    reference: project.reference ?? discover(project.events).variants[0].route,
    predecessor: { projectId: project.id, scenarioId: scenario.id },
  };
}

export function sameLog(a: LogEvent[], b: LogEvent[]) {
  if (a.length !== b.length) return false;
  const signature = (items: LogEvent[]) =>
    items.map((e) => JSON.stringify([e.caseId, e.activity, e.start, e.end])).sort();
  const left = signature(a),
    right = signature(b);
  return left.every((e, i) => e === right[i]);
}

export function parseProject(input: string): Project {
  if (input.length > MAX_FILE) throw new StudioError('size');
  try {
    const project = projectSchema.parse(JSON.parse(input));
    const required = projectFormat(project);
    if (
      (project.format === 'openegiz.studio/1' && required !== project.format) ||
      (required === 'openegiz.studio/3' && project.format !== required)
    )
      throw new StudioError('invalidProject');
    if ((project.origin === 'twin') !== !!project.executed) throw new StudioError('invalidProject');
    if (project.origin === 'design') {
      if (
        !project.drawing ||
        project.events.length ||
        project.scenarios.length ||
        project.reference ||
        project.derivation ||
        project.line
      )
        throw new StudioError('invalidProject');
      return project;
    }
    // A result file carries its executed graph separately from any newer
    // draft. Verify reproducibility, including event order and resource slots.
    if (project.executed) {
      const { model, threshold } = project.executed;
      const result = execute(model);
      const expected = threshold ? intervals(model, result, threshold) : result.run?.log.events;
      if (
        !expected ||
        expected.length !== project.events.length ||
        expected.some((e, i) => {
          const observed = project.events[i];
          return (
            e.caseId !== observed.caseId ||
            e.activity !== observed.activity ||
            e.start !== observed.start ||
            e.end !== observed.end ||
            e.resource !== observed.resource
          );
        })
      )
        throw new StudioError('differentRun');
    }
    const log = discover(project.events);
    const ids = new Set<string>();
    if (project.scenarios.length && canSimulate(log)) throw new StudioError('invalidProject');
    for (const scenario of project.scenarios) {
      if (ids.has(scenario.id) || !matchesModel(log, scenario.model)) throw new StudioError('invalidProject');
      ids.add(scenario.id);
      // Verify saved runs are executable before opening an imported project.
      const predicted = simulate(log, scenario.model);
      if (scenario.followUp) {
        checkSize(scenario.followUp.events);
        if (
          sameLog(project.events, scenario.followUp.events) ||
          sameLog(predicted.log.events, scenario.followUp.events)
        )
          throw new StudioError('sameLog');
      }
    }
    return project;
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError('invalidProject');
  }
}
export function projectJson(project: Project) {
  const json = JSON.stringify(project);
  if (new Blob([json]).size > MAX_FILE) throw new StudioError('size');
  return json;
}
