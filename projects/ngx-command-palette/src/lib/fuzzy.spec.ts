// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

import type { Command } from './command.model';
import { fuzzyMatch, highlightSegments, matchCommand } from './fuzzy';

describe('fuzzyMatch', () => {
  it('matches an empty query with score 0', () => {
    expect(fuzzyMatch('', 'Anything')).toEqual({ score: 0, indices: [] });
  });

  it('returns null when characters are missing or out of order', () => {
    expect(fuzzyMatch('xyz', 'Open settings')).toBeNull();
    expect(fuzzyMatch('tes', 'set')).toBeNull();
    expect(fuzzyMatch('longer than text', 'short')).toBeNull();
  });

  it('is case and accent insensitive', () => {
    expect(fuzzyMatch('CAFE', 'Café menu')?.indices).toEqual([0, 1, 2, 3]);
    expect(fuzzyMatch('città', 'Citta')).not.toBeNull();
  });

  it('ignores spaces in the query', () => {
    expect(fuzzyMatch('new proj', 'New project')?.indices).toEqual([0, 1, 2, 4, 5, 6, 7]);
  });

  it('prefers word starts over scattered letters', () => {
    // "gs" must pick the initials of "Go to Settings", not any other "s"
    expect(fuzzyMatch('gs', 'Go to Settings')?.indices).toEqual([0, 6]);
    expect(fuzzyMatch('np', 'New project')?.indices).toEqual([0, 4]);
  });

  it('recognizes camelCase boundaries', () => {
    expect(fuzzyMatch('tb', 'toggleBold')?.indices).toEqual([0, 6]);
  });

  it('ranks consecutive and prefix matches higher', () => {
    const prefix = fuzzyMatch('set', 'Settings')!.score;
    const inner = fuzzyMatch('set', 'Reset password')!.score;
    const scattered = fuzzyMatch('set', 'Sales report table')!.score;
    expect(prefix).toBeGreaterThan(inner);
    expect(inner).toBeGreaterThan(scattered);
  });

  it('prefers the shorter text for equal matches', () => {
    expect(fuzzyMatch('home', 'Home')!.score).toBeGreaterThan(
      fuzzyMatch('home', 'Home page')!.score,
    );
  });

  it('finds the best alignment, not the first one', () => {
    // the first "a" is in "Data", but the best match is the start of "Analytics"
    expect(fuzzyMatch('an', 'Data Analytics')?.indices).toEqual([5, 6]);
  });
});

describe('highlightSegments', () => {
  it('splits text into matched and unmatched parts', () => {
    expect(highlightSegments('Settings', [0, 1, 2])).toEqual([
      { text: 'Set', match: true },
      { text: 'tings', match: false },
    ]);
    expect(highlightSegments('abc', [1])).toEqual([
      { text: 'a', match: false },
      { text: 'b', match: true },
      { text: 'c', match: false },
    ]);
  });

  it('returns the whole text when nothing matched', () => {
    expect(highlightSegments('abc', [])).toEqual([{ text: 'abc', match: false }]);
    expect(highlightSegments('', [])).toEqual([]);
  });
});

describe('matchCommand', () => {
  const command: Command = {
    id: 'theme',
    label: 'Toggle theme',
    description: 'Switch between light and dark',
    keywords: ['appearance', 'night'],
    run: () => undefined,
  };

  it('matches the label with highlight indices', () => {
    expect(matchCommand('tog', command)?.indices).toEqual([0, 1, 2]);
  });

  it('matches keywords without label highlight', () => {
    const m = matchCommand('night', command);
    expect(m).not.toBeNull();
    expect(m?.indices).toEqual([]);
  });

  it('matches the description with a lower weight than the label', () => {
    const viaDescription = matchCommand('light', command)!;
    const viaLabel = matchCommand('light', { ...command, label: 'Light mode' })!;
    expect(viaDescription.score).toBeLessThan(viaLabel.score);
  });

  it('ignores scattered letters in description and keywords', () => {
    const install: Command = {
      id: 'i',
      label: 'Copy install command',
      description: 'npm i @rrstudioapps/ngx-command-palette',
      run: () => undefined,
    };
    expect(matchCommand('set', install)).toBeNull();
    expect(matchCommand('npm', install)).not.toBeNull();
    expect(matchCommand('ngx', install)).not.toBeNull();
  });

  it('returns null when nothing matches', () => {
    expect(matchCommand('zzz', command)).toBeNull();
  });
});

describe('fuzzyMatch with reused tables', () => {
  it('does not depend on what was matched before', () => {
    const before = fuzzyMatch('abc', 'a-b-c');
    // A long text grows the internal tables; a short one after it must not see stale data
    fuzzyMatch('hello', 'x'.repeat(3000) + 'hello world');
    fuzzyMatch('zzz', 'zz');
    expect(fuzzyMatch('abc', 'a-b-c')).toEqual(before);
  });

  it('matches in very long texts and reports the right indices', () => {
    const match = fuzzyMatch('hello', 'x'.repeat(2000) + 'hello');
    expect(match?.indices).toEqual([2000, 2001, 2002, 2003, 2004]);
  });

  it('keeps indices in UTF-16 units around emoji', () => {
    expect(fuzzyMatch('b', 'a😀b')?.indices).toEqual([3]);
  });

  it('ignores accents and case in both the text and the query', () => {
    expect(fuzzyMatch('cafe', 'Café Crème')?.indices).toEqual([0, 1, 2, 3]);
    expect(fuzzyMatch('ÉCLAIR', 'eclair')?.indices).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('returns null when the letters are not in order, without scoring', () => {
    expect(fuzzyMatch('ba', 'ab')).toBeNull();
    expect(fuzzyMatch('abc', 'ab')).toBeNull();
  });

  it('ignores spaces in the query', () => {
    expect(fuzzyMatch('o s', 'Open settings')?.indices).toEqual(
      fuzzyMatch('os', 'Open settings')?.indices,
    );
  });
});

describe('matchCommand with several words', () => {
  const sisal: Command = {
    id: 'sisal-tracking',
    label: 'Applicazioni — SISAL — Tracking Flussi SFTP',
    keywords: [
      'configurazioni',
      'applicazioni',
      'app',
      'log',
      'tracking',
      'sisal',
      'export',
      'documenti',
    ],
    run: () => undefined,
  };

  it('keeps matching the words in the order of the label', () => {
    expect(matchCommand('applicazioni sisal', sisal)).not.toBeNull();
  });

  it('matches the words in any order', () => {
    expect(matchCommand('sisal applicazioni', sisal)).not.toBeNull();
    expect(matchCommand('tracking sisal', sisal)).not.toBeNull();
    expect(matchCommand('sftp tracking applicazioni', sisal)).not.toBeNull();
  });

  it('combines words found in the label and in different keywords', () => {
    const command: Command = {
      id: 'x',
      label: 'Open the console',
      keywords: ['logs', 'server'],
      run: () => undefined,
    };
    expect(matchCommand('server open', command)).not.toBeNull();
    expect(matchCommand('server logs console', command)).not.toBeNull();
    expect(matchCommand('app log tracking sisal', sisal)).not.toBeNull();
  });

  it('combines the label and the description', () => {
    const command: Command = {
      id: 'theme',
      label: 'Toggle theme',
      description: 'Switch between light and dark',
      run: () => undefined,
    };
    expect(matchCommand('dark toggle', command)).not.toBeNull();
  });

  it('needs every word to match', () => {
    expect(matchCommand('sisal zzz', sisal)).toBeNull();
    expect(matchCommand('app log tracking zzz', sisal)).toBeNull();
  });

  it('highlights the label characters of all the words, in ascending order', () => {
    const command: Command = { id: 'x', label: 'Open settings', run: () => undefined };
    const m = matchCommand('settings open', command)!;
    expect(m.indices).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('does not let a lone letter match anywhere in the label', () => {
    const command: Command = { id: 'x', label: 'Banana split', run: () => undefined };
    expect(matchCommand('split n', command)).toBeNull();
    expect(matchCommand('split b', command)).not.toBeNull();
  });

  it('ranks a label match above the same words found only in keywords', () => {
    const inLabel: Command = { id: 'a', label: 'Sisal tracking', run: () => undefined };
    const inKeywords: Command = {
      id: 'b',
      label: 'Other',
      keywords: ['sisal', 'tracking'],
      run: () => undefined,
    };
    expect(matchCommand('tracking sisal', inLabel)!.score).toBeGreaterThan(
      matchCommand('tracking sisal', inKeywords)!.score,
    );
  });

  it('leaves single-word queries and blank queries as they were', () => {
    expect(matchCommand('sisal', sisal)).not.toBeNull();
    expect(matchCommand('   ', sisal)).toEqual({ score: 0, indices: [] });
    expect(matchCommand('zzz', sisal)).toBeNull();
  });
});
