import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { cleanupFixtures, scratchProject } from '../dashboard/fixtures';
import { candidatePaths, relativeImports } from '../frontier/next';
import { RALPH_HOME } from '../loop/paths';
import { currentLoop, findLoopNameFile, stuckLabelOf, wipLabelFor, wipLabelOf } from './loop-name';

afterAll(cleanupFixtures);

// The roster the reads resolve to: a scratch project naming ralph and rafa.
process.env.RALPH_PROJECT = scratchProject('loop-name');

/**
 * Two loops, one tracker. The labels carry the identity — `ralph-wip` and
 * `rafa-wip` — so an issue says who has it without a second lookup, and the
 * name in the label is the only thing that varies between the two.
 *
 * The asymmetry pinned here is the whole design: reads span both loops
 * (a claim is a claim, whoever wrote it) and the write names exactly one.
 */
describe('loop identity', () => {
  it('defaults to ralph, which is the identity already on the tracker', () => {
    // The loop-name file is named explicitly as absent. `currentLoop`'s second
    // parameter defaults to `findLoopNameFile()`, which walks up from the CWD
    // — so leaving it out asserted the default against whatever worktree the
    // suite happened to run in, and this case failed in every checkout whose
    // `.ralph/loop-name` was not `ralph`. The file's own semantics are the
    // nested describe's below.
    expect(currentLoop({}, null)).toBe('ralph');
    expect(currentLoop({ RALPH_LOOP_NAME: '' }, null)).toBe('ralph');
  });

  it('claims under the loop the supervisor names', () => {
    expect(wipLabelFor(currentLoop({ RALPH_LOOP_NAME: 'rafa' }))).toBe('rafa-wip');
    expect(wipLabelFor(currentLoop({ RALPH_LOOP_NAME: 'ralph' }))).toBe('ralph-wip');
  });

  it('refuses a name no reader consults rather than claiming under it', () => {
    // A claim written as `rafa2-wip` fences nothing: every read here asks for
    // a known loop, so the other supervisor would walk straight over it.
    expect(() => currentLoop({ RALPH_LOOP_NAME: 'rafa2' })).toThrow(/ralph, rafa/);
  });

  /**
   * The HAND path. Under the supervisor `RALPH_LOOP_NAME` is always exported,
   * so the file is never consulted; a maintainer running `bun run next --
   * --take-one` from the second worktree has no such export, and before this
   * was read here that claim went out as `ralph-wip` from a checkout whose
   * every other mark said `rafa`.
   */
  describe('resolved from the worktree when the environment is silent', () => {
    const loopNameFile = (contents: string | null): string => {
      const dir = join(tmpdir(), `loop-name-${randomUUID()}`);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, '.loop-name');
      if (contents !== null) writeFileSync(file, contents);
      return file;
    };

    it('reads the name the worktree carries', () => {
      expect(currentLoop({}, loopNameFile('rafa\n'))).toBe('rafa');
      expect(currentLoop({}, loopNameFile('rafa'))).toBe('rafa');
    });

    it('still lets the environment win, which is what the supervisor exports', () => {
      expect(currentLoop({ RALPH_LOOP_NAME: 'ralph' }, loopNameFile('rafa\n'))).toBe('ralph');
    });

    it('defaults to ralph only when the worktree makes no claim at all', () => {
      expect(currentLoop({}, loopNameFile(null))).toBe('ralph');
    });

    /**
     * The default is not neutral — it is the loop that owns the tracker's
     * original labels — so falling back from a file that EXISTS but says
     * nothing would hand the second loop the first one's claim at exactly the
     * moment its identity broke. Refusing costs a message; defaulting costs a
     * claim nobody can attribute.
     */
    it('refuses a file that exists but yields no name, rather than defaulting', () => {
      expect(() => currentLoop({}, loopNameFile(''))).toThrow(/is empty/);
      expect(() => currentLoop({}, loopNameFile('  \n'))).toThrow(/is empty/);
    });

    it('refuses an unreadable file rather than defaulting past it', () => {
      const dir = join(tmpdir(), `loop-name-${randomUUID()}`);
      mkdirSync(join(dir, '.loop-name'), { recursive: true });
      expect(() => currentLoop({}, join(dir, '.loop-name'))).toThrow(/could not be read/);
    });

    /**
     * `frontier/next.ts` runs the pinned `origin/main` payload out of a
     * temporary directory, so the identity cannot be resolved from this
     * file's own location — it would look beside `/tmp/ralph-next-*`, find
     * nothing, and claim `ralph-wip` from the rafa worktree. The cwd is the
     * operator's, and that is whose identity the claim carries.
     */
    it('finds the name by walking up from the working directory', () => {
      const root = join(tmpdir(), `worktree-${randomUUID()}`);
      mkdirSync(join(root, '.ralph'), { recursive: true });
      writeFileSync(join(root, '.ralph', 'loop-name'), 'rafa\n');
      mkdirSync(join(root, 'src', 'server'), { recursive: true });

      expect(findLoopNameFile(root)).toBe(join(root, '.ralph', 'loop-name'));
      // From a subdirectory it must resolve the same, or the answer depends
      // on where the operator happened to be standing.
      expect(findLoopNameFile(join(root, 'src', 'server'))).toBe(
        join(root, '.ralph', 'loop-name'),
      );
      expect(currentLoop({}, findLoopNameFile(join(root, 'src')))).toBe('rafa');
    });

    it('gives up at the filesystem root rather than walking forever', () => {
      const bare = join(tmpdir(), `no-worktree-${randomUUID()}`);
      mkdirSync(bare, { recursive: true });

      expect(findLoopNameFile(bare)).toBeNull();
      expect(currentLoop({}, findLoopNameFile(bare))).toBe('ralph');
    });

    it('names the file, not the variable, when the file is what is wrong', () => {
      // The operator has to know WHICH of the two inputs to go and fix.
      expect(() => currentLoop({}, loopNameFile('rafa2\n'))).toThrow(/\.loop-name must be one of/);
      expect(() => currentLoop({ RALPH_LOOP_NAME: 'rafa2' })).toThrow(/RALPH_LOOP_NAME must be/);
    });
  });

  it('reads a claim or a wedge from either loop, and names which', () => {
    expect(wipLabelOf(['ready-for-agent', 'rafa-wip'])).toBe('rafa-wip');
    expect(wipLabelOf(new Set(['ralph-wip']))).toBe('ralph-wip');
    expect(wipLabelOf(['ready-for-agent'])).toBeNull();
    expect(stuckLabelOf(['rafa-blocked'])).toBe('rafa-blocked');
    expect(stuckLabelOf(['ralph-wip'])).toBeNull();
  });
});

describe('what the module loads', () => {
  it('never reaches the frontier, whatever its imports grow into', () => {
    const read = (path: string): string | null => {
      try {
        return readFileSync(join(RALPH_HOME, path), 'utf8');
      } catch {
        return null;
      }
    };
    const loaded = new Set<string>();
    const walk = (path: string): void => {
      if (loaded.has(path)) return;
      loaded.add(path);
      for (const specifier of relativeImports(read(path) ?? '')) {
        const found = candidatePaths(path, specifier).find((candidate) => read(candidate) !== null);
        if (found !== undefined) walk(found);
      }
    };
    walk('claims/loop-name.ts');

    expect(loaded).toContain('models/roster.ts');
    expect([...loaded].filter((path) => path.startsWith('frontier/'))).toEqual([]);
  });
});
