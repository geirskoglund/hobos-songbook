import test from 'node:test';
import assert from 'node:assert/strict';
import {filePlacement} from '../src/sync/removals.ts';

// #163: hvor en fil ligger, avgjør om den hører til en aktiv sangbok, en slettet sangbok,
// er tatt ut av appen eller ligger et ukjent sted. Sanger og setlister bruker samme regel.
const standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard', folderId: 'id:std'},
  old = {id: 'old', name: 'Gammel', path: '/Songbooks/Gammel', folderId: 'id:old', deleted: true},
  books = [standard, old];

for (const [path, want] of [
  ['/Songbooks/Standard/Private/En.cho', {kind: 'active', book: standard, area: 'Private'}],
  ['/Songbooks/Standard/Private/Konsert.setlist', {kind: 'active', book: standard, area: 'Private'}],
  ['/songbooks/standard/private/en.cho', {kind: 'active', book: standard, area: 'Private'}],
  ['/Songbooks/Standard/Shared/En.cho', {kind: 'active', book: standard, area: 'Shared'}],
  ['/Songbooks/Standard/Import/Venn/Mappe/En.cho', {kind: 'active', book: standard, area: 'Import'}],
  ['/Songbooks/Gammel/Private/En.cho', {kind: 'deleted', book: old}],
  ['/Songbooks/Gammel/Private/Konsert.setlist', {kind: 'deleted', book: old}],
  ['/Songbooks/Standard/Originals/En.cho', {kind: 'removed'}],
  ['/Songbooks/Gammel/Originals/En.cho', {kind: 'removed'}],
  ['/Songbooks/Standard/Deleted/En.cho', {kind: 'removed'}],
  ['/Songbooks/Standard/Deleted/Konsert.setlist', {kind: 'removed'}],
  ['/songbooks/standard/deleted/Undermappe/En.cho', {kind: 'removed'}],
  ['/Songbooks/Gammel/Deleted/En.cho', {kind: 'removed'}],
  ['/Annet/En.cho', {kind: 'removed'}],
  ['/Songbooks/En.cho', {kind: 'removed'}],
  ['/Songbooks/Standard/Annet/En.cho', {kind: 'unknown'}],
  ['/Songbooks/Standard/Private/Mappe/En.cho', {kind: 'unknown'}],
  ['/Songbooks/Ukjent/Private/En.cho', {kind: 'unknown'}],
])
  test(`placement: ${path} is ${want.kind}`, () => {
    assert.deepEqual(filePlacement(path, books), want);
  });
