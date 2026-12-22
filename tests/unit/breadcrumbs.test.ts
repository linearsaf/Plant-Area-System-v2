import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBreadcrumbs, shouldUseHistoryBack } from '../../packages/ui/src/breadcrumbs-model';

test('multi-module module home prepends Beranda and strips href from current item', () => {
  assert.deepEqual(
    resolveBreadcrumbs([{ label: 'Bag Filter', href: '/bag-filter' }], { showPortalHome: true }),
    [{ label: 'Beranda', href: '/' }, { label: 'Bag Filter' }],
  );
});

test('single-module module home hides breadcrumbs when fewer than two segments remain', () => {
  assert.deepEqual(resolveBreadcrumbs([{ label: 'Bag Filter' }], { showPortalHome: false }), []);
  assert.deepEqual(resolveBreadcrumbs([{ label: 'Profil & keamanan' }], { showPortalHome: false }), []);
});

test('single-module detail page omits Beranda link and keeps module link', () => {
  assert.deepEqual(
    resolveBreadcrumbs(
      [
        { label: 'Bag Filter', href: '/bag-filter' },
        { label: '562-BF1', code: true },
      ],
      { showPortalHome: false },
    ),
    [
      { label: 'Bag Filter', href: '/bag-filter' },
      { label: '562-BF1', code: true },
    ],
  );
});

test('resolveBreadcrumbs avoids duplicate Beranda, skips blank labels, respects includeHome=false, and strips preferBack on current page', () => {
  assert.deepEqual(
    resolveBreadcrumbs(
      [
        { label: 'Beranda', href: '/' },
        { label: '   ' },
        { label: 'Drawing Control', href: '/drawings' },
        { label: 'Drawing Library', href: '/drawings/library', preferBack: true },
      ],
      { showPortalHome: true },
    ),
    [
      { label: 'Beranda', href: '/' },
      { label: 'Drawing Control', href: '/drawings' },
      { label: 'Drawing Library' },
    ],
  );

  assert.deepEqual(
    resolveBreadcrumbs([{ label: 'Bag Filter' }], { showPortalHome: true, includeHome: false }),
    [],
  );

  assert.deepEqual(
    resolveBreadcrumbs(
      [
        { label: 'Drawing Control', href: '/drawings' },
        { label: 'Drawing Library', href: '/drawings/library', preferBack: true },
        { label: 'DWG-001', code: true },
      ],
      { showPortalHome: true },
    ),
    [
      { label: 'Beranda', href: '/' },
      { label: 'Drawing Control', href: '/drawings' },
      { label: 'Drawing Library', href: '/drawings/library', preferBack: true },
      { label: 'DWG-001', code: true },
    ],
  );
});

test('shouldUseHistoryBack matches only same-origin exact pathname', () => {
  const origin = 'https://localhost:9443';
  assert.equal(
    shouldUseHistoryBack(
      '/drawings/library',
      'https://localhost:9443/drawings/library?q=pump&tab=wip',
      origin,
    ),
    true,
  );
  assert.equal(
    shouldUseHistoryBack('/drawings/library', 'https://localhost:9443/drawings/library/', origin),
    false,
  );
  assert.equal(
    shouldUseHistoryBack('/drawings/library', 'https://localhost:9443/drawings/tasks', origin),
    false,
  );
  assert.equal(
    shouldUseHistoryBack('/drawings/library', 'https://evil.example/drawings/library', origin),
    false,
  );
  assert.equal(shouldUseHistoryBack('/drawings/library', '', origin), false);
  assert.equal(shouldUseHistoryBack('/drawings/library', 'not-a-url', origin), false);
});
