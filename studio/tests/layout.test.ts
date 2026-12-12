import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraph } from '../src/domain/layout';
import { discover } from '../src/domain/mining';
import { exampleProject } from '../src/domain/project';

test('graph layout covers examples, self-loops, disconnected traces and rework', () => {
  for (const log of [
    ...(['bakery', 'mine'] as const).map((k) => discover(exampleProject(k, k).events)),
    ...[
      [['one']],
      [['X', 'X']],
      [['a', 'b', 'c', 'a'], ['d'], ['e', 'f'], ['a', 'e', 'd', 'e']],
      [
        ['constructor', '__proto__', 'constructor'],
        ['a', 'b', 'c', 'd'],
      ],
    ].map((traces) =>
      discover(
        traces.flatMap((trace, j) =>
          trace.map((name, i) => ({ activity: name, caseId: String(j), start: i, end: i + 1 })),
        ),
      ),
    ),
  ]) {
    for (const narrow of [false, true]) {
      const layout = layoutGraph(log, narrow);
      assert.equal(layout.positions.size, log.nodes.size);
      assert.equal(layout.links.length, log.edges.size);
      assert.ok(layout.width > 0 && layout.height > 0);
      for (const point of [...layout.positions.values(), ...layout.links.map((l) => l.label)]) {
        assert.ok(point.x > 0 && point.x < layout.width && point.y > 0 && point.y < layout.height);
      }
      for (const edge of layout.links) assert.doesNotMatch(edge.path, /NaN|undefined/);
    }
  }
});
