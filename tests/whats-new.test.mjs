import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {appLog, buildLog, checkPull, parseEntry} from '../scripts/whats-new.mjs';

// #319: loggen «Hva er nytt»: én fil per PR i whats-new/, og datoene fra git.

const at = time => new Date(time);
const entry = (number, time, text) => ({...parseEntry(`${number}.txt`, text), number, time: at(time)});

test('one heading per date, newest first, with the newest PR first and its points as written', () => {
  const log = buildLog({'2026-12-17': ['Gammelt punkt']}, [
    entry(5, '2026-12-18T10:00:00Z', 'Første\nAndre\n'),
    entry(4, '2026-12-18T12:00:00Z', 'Nyest\n'),
    entry(6, '2026-12-20T12:00:00Z', 'Senere dag\n'),
  ]);
  assert.deepEqual(log, [
    {date: '20. desember 2026', points: ['Senere dag'], technical: false},
    {date: '18. desember 2026', points: ['Nyest', 'Første', 'Andre'], technical: false},
    {date: '17. desember 2026', points: ['Gammelt punkt'], technical: false},
  ]);
});

test('technical improvements are told once per date, apart from the points', () => {
  const log = buildLog({'2026-12-18': ['Fra start', 'Tekniske forbedringer']}, [
    entry(7, '2026-12-18T10:00:00Z', 'Tekniske forbedringer\n'),
    entry(8, '2026-12-18T11:00:00Z', 'Tekniske forbedringer'),
    entry(9, '2026-12-19T11:00:00Z', 'Tekniske forbedringer'),
  ]);
  assert.deepEqual(log, [
    {date: '19. desember 2026', points: [], technical: true},
    {date: '18. desember 2026', points: ['Fra start'], technical: true},
  ]);
});

test('the date is the day in Norway, in winter and summer', () => {
  const date = time => buildLog({}, [entry(1, time, 'Punkt')])[0].date;
  assert.equal(date('2026-12-18T23:30:00Z'), '19. desember 2026');
  assert.equal(date('2026-12-18T22:59:00Z'), '18. desember 2026');
  assert.equal(date('2027-07-01T22:30:00Z'), '2. juli 2027');
});

test('an entry has points or says that the user notices nothing, never both or neither', () => {
  assert.deepEqual(parseEntry('1.txt', '\r\nEtt punkt \r\n\r\nTo punkter\r\n'), {
    points: ['Ett punkt', 'To punkter'],
    technical: false,
  });
  assert.deepEqual(parseEntry('1.txt', 'Tekniske forbedringer\n'), {points: [], technical: true});
  assert.throws(() => parseEntry('1.txt', ' \n'), /1\.txt er tom/);
  assert.throws(() => parseEntry('1.txt', 'Et punkt\nTekniske forbedringer'), /alene/);
});

test('a point has at most 100 characters', () => {
  assert.equal(parseEntry('1.txt', 'å'.repeat(100)).points.length, 1);
  assert.throws(() => parseEntry('1.txt', 'å'.repeat(101)), /1\.txt.*101 tegn.*100/s);
  assert.throws(() => buildLog({'2026-12-12': ['x'.repeat(101)]}, []), /start\.json.*101 tegn/s);
});

/** Et repo med loggen, der `merge` slår sammen en PR til master slik GitHub gjør. */
async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), 'whats-new-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const git = (time, ...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: time,
        GIT_COMMITTER_DATE: time,
        GIT_AUTHOR_NAME: 'x',
        GIT_AUTHOR_EMAIL: 'x@example.test',
        GIT_COMMITTER_NAME: 'x',
        GIT_COMMITTER_EMAIL: 'x@example.test',
      },
    });
  const write = (name, text) => writeFile(join(root, 'whats-new', name), text);
  await mkdir(join(root, 'whats-new'));
  const first = '2026-12-01T10:00:00Z';
  git(first, 'init', '-q', '-b', 'master');
  await write('start.json', '{"2026-12-12": ["Startinnhold"]}');
  const commit = (time, message) => {
    git(time, 'add', '-A');
    git(time, 'commit', '-q', '-m', message);
  };
  /** origin/master følger master, som etter en henting fra GitHub. */
  const publish = () => git(first, 'update-ref', 'refs/remotes/origin/master', 'master');
  commit(first, 'start');
  publish();
  return {
    root,
    write,
    commit,
    branch: (name, from = 'master') => git(first, 'checkout', '-q', '-b', name, from),
    checkout: name => git(first, 'checkout', '-q', name),
    mergeInto: (target, name, time) => {
      git(time, 'checkout', '-q', target);
      git(time, 'merge', '-q', '--no-ff', '-m', `merge ${name}`, name);
      publish();
    },
  };
}
const built = at('2026-12-21T12:00:00Z');

test('the date is the merge, and a corrected point keeps it', async t => {
  const repo = await repository(t);
  repo.branch('pr-10');
  await repo.write('10.txt', 'Punkt med skrivefiel');
  repo.commit('2026-12-14T10:00:00Z', 'pr 10');
  repo.mergeInto('master', 'pr-10', '2026-12-16T10:00:00Z');
  repo.branch('pr-11');
  await repo.write('10.txt', 'Punkt uten skrivefeil');
  await repo.write('11.txt', 'Tekniske forbedringer');
  repo.commit('2026-12-17T10:00:00Z', 'pr 11');
  repo.mergeInto('master', 'pr-11', '2026-12-18T10:00:00Z');
  assert.deepEqual(await appLog(repo.root, built), [
    {date: '18. desember 2026', points: [], technical: true},
    {date: '16. desember 2026', points: ['Punkt uten skrivefeil'], technical: false},
    {date: '12. desember 2026', points: ['Startinnhold'], technical: false},
  ]);
});

test('a PR on test comes first, on the day of the build, and has only what its own version has', async t => {
  const repo = await repository(t);
  for (const name of ['pr-10', 'pr-11', 'pr-12']) {
    repo.branch(name);
    await repo.write(`${name.slice(3)}.txt`, `Punkt fra ${name}`);
    repo.commit('2026-12-13T10:00:00Z', name);
    repo.checkout('master');
  }
  repo.mergeInto('master', 'pr-10', '2026-12-16T10:00:00Z');
  // Master hentes inn i PR-en: PR 10 beholder dagen den ble merget, ikke dagen den kom inn i grenen.
  repo.mergeInto('pr-11', 'master', '2026-12-19T10:00:00Z');
  repo.mergeInto('master', 'pr-12', '2026-12-20T10:00:00Z');
  repo.checkout('pr-11');
  assert.deepEqual(await appLog(repo.root, built), [
    {date: '21. desember 2026', points: ['Punkt fra pr-11'], technical: false},
    {date: '16. desember 2026', points: ['Punkt fra pr-10'], technical: false},
    {date: '12. desember 2026', points: ['Startinnhold'], technical: false},
  ]);
});

test('two open PRs both add points without a conflict', async t => {
  const repo = await repository(t);
  for (const name of ['pr-10', 'pr-11']) {
    repo.branch(name);
    await repo.write(`${name.slice(3)}.txt`, name);
    repo.commit('2026-12-13T10:00:00Z', name);
    repo.checkout('master');
  }
  repo.mergeInto('master', 'pr-10', '2026-12-16T10:00:00Z');
  repo.mergeInto('master', 'pr-11', '2026-12-16T11:00:00Z');
  assert.deepEqual((await appLog(repo.root, built))[0].points, ['pr-11', 'pr-10']);
});

test('without the whole history there is no log, rather than one with wrong dates', async t => {
  const repo = await repository(t);
  repo.branch('pr-10');
  await repo.write('10.txt', 'Punkt');
  repo.commit('2026-12-14T10:00:00Z', 'pr 10');
  const shallow = join(repo.root, 'shallow');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${repo.root.replaceAll('\\', '/')}`, shallow], {
    stdio: 'pipe',
  });
  await assert.rejects(appLog(shallow, built), /historikken/);
});

test('a file that belongs to no PR stops the build', async t => {
  const repo = await repository(t);
  await repo.write('nytt.txt', 'Punkt');
  await assert.rejects(appLog(repo.root, built), /nytt\.txt/);
});

test('validate stops a PR without an entry and tells what to do', async t => {
  const repo = await repository(t);
  const missing = /PR #12 mangler.*whats-new\/12\.txt.*100 tegn.*Tekniske forbedringer/s;
  await assert.rejects(checkPull(repo.root, '12'), missing);
  // En gren fra før loggen fantes, har ikke mappen.
  await assert.rejects(checkPull(join(repo.root, 'finnes-ikke'), '12'), missing);
  await repo.write('12.txt', 'x'.repeat(101));
  await assert.rejects(checkPull(repo.root, '12'), /101 tegn/);
  await repo.write('12.txt', 'Tekniske forbedringer');
  await checkPull(repo.root, '12');
  await repo.write('12.txt', 'Et punkt');
  await checkPull(repo.root, '12');

  const run = number =>
    spawnSync(process.execPath, [resolve('scripts/whats-new.mjs'), number], {cwd: repo.root, encoding: 'utf8'});
  assert.equal(run('12').status, 0);
  const failed = run('13');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^PR #13 mangler/);
});

test('validate checks the entry of every PR that is not documentation only', async () => {
  const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(
    workflow,
    /if: github\.event_name == 'pull_request' && steps\.scope\.outputs\.docs-only != 'true'\r?\n\s+run: node \.ci-infra\/scripts\/whats-new\.mjs \$\{\{ github\.event\.pull_request\.number \}\}/,
  );
});
