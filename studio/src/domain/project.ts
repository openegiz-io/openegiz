import { z } from 'zod';
import { checkSize, labelSchema, logSchema, MAX_FILE, StudioError, type LogEvent } from './log';
import { lineSchema, generate, exampleLines, type Example } from './examples';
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
  format: z.literal('openegiz.studio/1'),
  engine: z.literal(ENGINE),
  id: labelSchema,
  name: labelSchema,
  origin: z.enum(['bakery', 'mine', 'csv', 'builder', 'telemetry']),
  file: labelSchema.optional(),
  derivation: derivationSchema.optional(),
  line: lineSchema.optional(),
  events: logSchema,
  updatedAt: z.number().int().nonnegative().max(7258118400000),
  scenarios: z.array(scenarioSchema).max(50),
  reference: z.array(labelSchema).min(1).max(25000).optional(),
});
export type Project = z.infer<typeof projectSchema>;
export type Workspace = Pick<Project, 'id' | 'name' | 'origin' | 'updatedAt'>;
export function newProject(
  name: string,
  origin: Project['origin'],
  events: LogEvent[],
  meta: Pick<Project, 'file' | 'line' | 'derivation'> = {},
): Project {
  checkSize(events);
  if (!labelSchema.safeParse(name).success) throw new StudioError('invalidProject');
  return {
    format: 'openegiz.studio/1',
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

export function exampleProject(kind: Example, name: string) {
  const line = exampleLines[kind];
  const events = generate(line, kind);
  return {
    ...newProject(name, kind, events, { line }),
    reference: line.stages.filter((s) => s.asset !== 'scale' && s.asset !== 'fuel').map((s) => s.name),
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
    const log = discover(project.events);
    if (project.reference && !log.variants.some((t) => t.id === JSON.stringify(project.reference)))
      throw new StudioError('invalidProject');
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
