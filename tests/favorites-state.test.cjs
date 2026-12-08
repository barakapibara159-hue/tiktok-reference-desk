'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { harness, item, IDS, HANDLE } = require('./helpers/content-harness.cjs');
const copy = (value) => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
function profileButton(h) {
  return h.shadows
    .find((root) => root.host.id === 'canzhao-profile-meta' && root.host.isConnected)
    .querySelector('.save-author');
}
function itemButton(h) {
  return h.control(`收藏作品 ${IDS[0]}`);
}
function value(h, kind) {
  const control = button(h, kind);
  return control.hasAttribute('aria-pressed')
    ? control.getAttribute('aria-pressed') === 'true'
    : control.textContent.includes('已收藏');
}
function button(h, kind) {
  return kind === 'author' ? profileButton(h) : itemButton(h);
}
async function fixture(t, { kind = 'item', favorite = false, holdActions = false } = {}) {
  const h = harness();
  t.after(h.close);
  if (kind === 'item') h.stored.items = [item(0, { favorite })];
  else h.stored.authors = [{ ...item(0).author, favorite }];
  await h.capture();
  assert.equal(value(h, kind), favorite);
  const original = h.window.chrome.runtime.sendMessage,
    states = [],
    actions = [];
  h.window.chrome.runtime.sendMessage = async (message) => {
    if (message.type === 'PAGE_STATE') {
      // Capture at request time; returning this later models a stale server read.
      const snapshot = copy(await original(message)),
        gate = deferred();
      states.push({
        message: copy(message),
        snapshot,
        resolve: (response) => gate.resolve(response === undefined ? snapshot : response),
      });
      return gate.promise;
    }
    if (message.type === 'PAGE_ACTION') {
      const gate = deferred(),
        entry = { message: copy(message), resolve: (response) => gate.resolve(response) };
      actions.push(entry);
      if (holdActions) {
        const override = await gate.promise;
        if (override !== undefined) return override;
      }
      return original(message);
    }
    return original(message);
  };
  return { h, states, actions, kind };
}

for (const kind of ['item', 'author'])
  for (const before of [false, true]) {
    test(`favorites state: ${kind} ${before ? 'unfavorite' : 'save'} applies confirmed action before a slow state read and ignores the late stale snapshot`, async (t) => {
      const { h, states, actions } = await fixture(t, { kind, favorite: before });
      h.control('刷新').click();
      await h.flush();
      assert.equal(states.length, 1);
      button(h, kind).click();
      await h.flush();
      assert.equal(actions.length, 1);
      assert.equal(
        actions[0].message.action,
        kind === 'author'
          ? before
            ? 'UPDATE_AUTHOR'
            : 'SAVE_AUTHOR'
          : before
            ? 'UPDATE_ITEM'
            : 'SAVE_ITEMS',
      );
      assert.equal(
        value(h, kind),
        !before,
        'the successful mutation must update its button without waiting for PAGE_STATE',
      );
      assert.equal(
        button(h, kind).disabled,
        false,
        'a completed favorite action must not remain locked behind a slow snapshot',
      );
      assert.equal(states.length, 1, 'force refresh must serialize behind the existing snapshot');
      states[0].resolve();
      await h.flush();
      assert.equal(
        value(h, kind),
        !before,
        'the pre-mutation snapshot cannot undo a confirmed favorite change',
      );
      assert.equal(
        states.length,
        2,
        'force refresh must actually send after the busy request finishes',
      );
      states[1].resolve();
      await h.flush();
      assert.equal(value(h, kind), !before);
    });
  }

for (const kind of ['item', 'author']) {
  test(`favorites state: repeated ${kind} clicks send one mutation and do not reverse a just-confirmed change`, async (t) => {
    const { h, actions, states } = await fixture(t, { kind, holdActions: true });
    button(h, kind).click();
    await h.flush();
    assert.equal(actions.length, 1);
    assert.equal(button(h, kind).disabled, true);
    assert.match(button(h, kind).textContent + ' ' + button(h, kind).title, /收藏中/);
    for (let count = 0; count < 4; count++) button(h, kind).click();
    await h.flush();
    assert.equal(actions.length, 1);
    assert.equal(value(h, kind), false, 'pending action must not claim saved');
    actions[0].resolve();
    await h.flush();
    assert.equal(value(h, kind), true);
    assert.equal(button(h, kind).disabled, false);
    assert.equal(actions.length, 1, 'queued clicks must not replay as an unfavorite after success');
    assert.equal(states.length, 1);
    states[0].resolve();
    await h.flush();
    assert.equal(value(h, kind), true);
  });
  test(`favorites state: a failed ${kind} PAGE_STATE refresh preserves a confirmed favorite`, async (t) => {
    const { h, states } = await fixture(t, { kind });
    button(h, kind).click();
    await h.flush();
    assert.equal(value(h, kind), true);
    assert.equal(states.length, 1);
    states[0].resolve({ ok: false, error: 'Synthetic unavailable snapshot' });
    await h.flush();
    assert.equal(value(h, kind), true);
    assert.equal(button(h, kind).disabled, false);
  });
  for (const before of [false, true])
    test(`favorites state: rejected ${kind} ${before ? 'unfavorite' : 'save'} preserves original state without false success`, async (t) => {
      const { h, actions } = await fixture(t, { kind, favorite: before, holdActions: true });
      button(h, kind).click();
      await h.flush();
      assert.equal(value(h, kind), before);
      assert.match(
        button(h, kind).textContent + ' ' + button(h, kind).title,
        before ? /取消中/ : /收藏中/,
      );
      actions[0].resolve({ ok: false, error: 'Synthetic favorite mutation failed' });
      await h.flush();
      assert.equal(value(h, kind), before);
      assert.equal(button(h, kind).disabled, false);
      const toolbar = h.shadows.find(
        (root) => root.host.id === 'canzhao-desk-helper' && root.host.isConnected,
      );
      assert.match(
        toolbar.querySelector('.message').textContent,
        /Synthetic favorite mutation failed/,
      );
    });
  test(`favorites state: the second ${kind} click in a double click cannot reverse the successful first click`, async (t) => {
    const { h, states, actions } = await fixture(t, { kind });
    button(h, kind).click();
    await h.flush();
    assert.equal(value(h, kind), true);
    assert.equal(button(h, kind).disabled, false);
    button(h, kind).dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, detail: 2 }));
    await h.flush();
    assert.equal(actions.length, 1);
    assert.equal(value(h, kind), true);
    states[0].resolve();
    await h.flush();
    assert.equal(value(h, kind), true);
  });
}

test('favorites state: confirmed author updates preserve other saved authors in the response', async (t) => {
  const { h, states } = await fixture(t, { kind: 'author' }),
    other = {
      ...item(0).author,
      id: '7101234567890123457',
      uniqueId: 'another.saved.creator',
      favorite: true,
    };
  h.stored.authors.push(other);
  profileButton(h).click();
  await h.flush();
  assert.equal(value(h, 'author'), true);
  assert.equal(
    h.stored.authors.find((author) => author.uniqueId === other.uniqueId)?.favorite,
    true,
  );
  assert.equal(h.stored.authors.find((author) => author.uniqueId === HANDLE)?.favorite, true);
  states[0].resolve();
  await h.flush();
  assert.equal(value(h, 'author'), true);
});

for (const [kind, before] of [
  ['author', false],
  ['author', true],
  ['item', true],
]) {
  test(`favorites state: a ${kind} ${before ? 'unfavorite' : 'save'} response cannot update the old profile after pushState before rescan`, async (t) => {
    const { h } = await fixture(t, { kind, favorite: before }),
      underlying = h.window.chrome.runtime.sendMessage,
      gate = deferred();
    let confirmed = null;
    h.window.chrome.runtime.sendMessage = async (message) => {
      const response = await underlying(message);
      if (message.type === 'PAGE_ACTION') {
        // The mutation completed for the original creator. Only delivery of
        // its response is delayed, independently of the subsequent navigation.
        confirmed = copy(response);
        await gate.promise;
      }
      return response;
    };
    const oldButton = button(h, kind);
    oldButton.click();
    await h.flush();
    assert.equal(confirmed?.ok, true);
    if (kind === 'author')
      assert.equal(
        confirmed.authors.find((author) => author.uniqueId === HANDLE)?.favorite,
        !before,
      );
    else assert.equal(confirmed.items.find((record) => record.id === IDS[0])?.favorite, !before);
    h.window.history.pushState({}, '', '/@different.creator');
    gate.resolve();
    await h.flush();
    assert.equal(
      oldButton.getAttribute('aria-pressed'),
      String(before),
      'the old profile must not consume a response after the live URL changes',
    );
    const toolbar = h.shadows.find(
      (root) => root.host.id === 'canzhao-desk-helper' && root.host.isConnected,
    );
    assert.doesNotMatch(
      toolbar?.querySelector('.message')?.textContent || '',
      /已收藏达人|已取消达人收藏|已取消此作品收藏|已收藏，保存在你的灵感库/,
      'late toggle continuations must not announce success on the new route',
    );
  });
}
