import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWelcomeMessage,
  buildWelcomeMessageHtml,
  buildWelcomeInlineKeyboard,
  buildSalaryInlineKeyboard,
  buildSalaryDetailInlineKeyboard,
  buildCompactConfirmPromptText,
  buildCompactConfirmPromptKeyboard,
  parseConfirmFinalPayload,
  buildSharedContactButton,
  cleanTelegramUsername,
  sanitizeTelegramLog,
  formatTelegramPayrollMonth,
  formatTelegramSalaryNotification,
  formatTelegramSalaryDetails,
} from './telegramHelpers';
import { PAYROLL_KEYS, calculatePayrollBreakdown } from './payrollCalculator';
import {
  processTelegramUpdate,
  TelegramUpdateDeps,
  isTransientNetworkError,
  computePollerBackoffMs,
  runTelegramPollerTick,
  syncTelegramBotCommands,
  CANONICAL_TELEGRAM_BOT_COMMANDS,
} from '../../server';
import { Employee, HrContactSettings, PayrollRecord } from '../types';

test('Test Case 1 & 2: Welcome message has proper line breaks and exact Khmer content', () => {
  const testChatId = '542109876';
  const message = buildWelcomeMessage(testChatId);

  assert.ok(message.includes('\n'), 'Message must contain actual line breaks');
  assert.ok(!message.includes('\\n'), 'Message must not contain double-escaped \\n');

  const expectedText = `👉️️️️️️ សូមស្វាគមន៍មកកាន់ Prime Way

👉️️️️️️ លេខ ID: 542109876

👉️️️️️️ សូមផ្ញើ លេខ ID នេះទៅ HR`;

  assert.strictEqual(message.trim(), expectedText.trim(), 'Message content must match exact specification');

  const htmlMessage = buildWelcomeMessageHtml(testChatId);
  assert.ok(htmlMessage.includes('<code>542109876</code>'), 'HTML message should wrap Chat ID in <code> for tap-to-copy');
  assert.ok(htmlMessage.includes('👉️️️️️️ សូមស្វាគមន៍មកកាន់ Prime Way'));
  assert.ok(htmlMessage.includes('👉️️️️️️ សូមផ្ញើ លេខ ID នេះទៅ HR'));
});

test('Test Case 3 & 4: Do not display English text and do not add extra descriptions', () => {
  const message = buildWelcomeMessage('123456');

  assert.ok(!message.toLowerCase().includes('welcome to'));
  assert.ok(!message.toLowerCase().includes('your telegram chat id'));
  assert.ok(!message.toLowerCase().includes('please send this'));
  assert.ok(!message.toLowerCase().includes('instructions'));

  const lines = message.split('\n').filter((l) => l.trim().length > 0);
  assert.strictEqual(lines.length, 3, 'Must have exactly 3 lines of text');
});

test('Test Case 5 & 6: Dynamic Chat ID substitution and intact Khmer Unicode', () => {
  const customChatId = '987654321';
  const message = buildWelcomeMessage(customChatId);

  assert.ok(message.includes(`លេខ ID: ${customChatId}`));
  assert.ok(!message.includes('${chatId}'));
  assert.ok(message.includes('👉️️️️️️ សូមស្វាគមន៍មកកាន់ Prime Way'));
  assert.ok(message.includes('👉️️️️️️ លេខ ID: 987654321'));
  assert.ok(message.includes('👉️️️️️️ សូមផ្ញើ លេខ ID នេះទៅ HR'));
});

test('Shared HR Contact & Keyboard Builders: same config drives /start and salary notifications', () => {
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    description: 'Contact HR for assistance.',
    isEnabled: true,
  };

  const welcomeKb = buildWelcomeInlineKeyboard('542109876', hrContact);
  assert.strictEqual(welcomeKb.inline_keyboard.length, 2, 'Welcome keyboard must have 2 vertical rows');
  assert.deepStrictEqual(welcomeKb.inline_keyboard[0], [
    { text: '📋 Copy ID', copy_text: { text: '542109876' } },
  ]);
  assert.deepStrictEqual(welcomeKb.inline_keyboard[1], [
    { text: 'Call Me', url: 'https://t.me/him_sreyneang' },
  ]);

  const salaryKb = buildSalaryInlineKeyboard('2026-11_EMP001', hrContact, false);
  assert.strictEqual(salaryKb.inline_keyboard.length, 2, 'Salary keyboard must have 2 rows');
  assert.deepStrictEqual(salaryKb.inline_keyboard[0], [
    { text: 'ព័ត៌មានលម្អិត', callback_data: 'detail:2026-11_EMP001' },
    { text: 'យល់ព្រម', callback_data: 'confirm:2026-11_EMP001' },
  ]);
  assert.deepStrictEqual(
    salaryKb.inline_keyboard[1][0],
    { text: 'ទាក់ទង HR', url: 'https://t.me/him_sreyneang' },
    'Salary contact button must use shared HR Contact Telegram URL'
  );

  // Updating username updates both welcome & salary contact URLs identically
  const updatedContact: HrContactSettings = {
    displayName: 'HR Support',
    telegramUsername: 'new_hr_admin',
    isEnabled: true,
  };
  assert.deepStrictEqual(
    buildWelcomeInlineKeyboard('542109876', updatedContact).inline_keyboard[1][0],
    { text: 'HR Support', url: 'https://t.me/new_hr_admin' }
  );
  assert.deepStrictEqual(
    buildSalaryInlineKeyboard('2026-11_EMP001', updatedContact).inline_keyboard[1][0],
    { text: 'ទាក់ទង HR', url: 'https://t.me/new_hr_admin' }
  );

  // Disabled or invalid username hides contact button on both
  const disabledContact: HrContactSettings = { ...hrContact, isEnabled: false };
  assert.strictEqual(buildSharedContactButton(disabledContact), null);
  assert.strictEqual(buildWelcomeInlineKeyboard('542109876', disabledContact).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryInlineKeyboard('2026-11_EMP001', disabledContact).inline_keyboard.length, 1);

  const missingUsername: HrContactSettings = { displayName: 'Call Me', telegramUsername: '', isEnabled: true };
  assert.strictEqual(buildSharedContactButton(missingUsername), null);
  assert.strictEqual(buildWelcomeInlineKeyboard('542109876', missingUsername).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryInlineKeyboard('2026-11_EMP001', missingUsername).inline_keyboard.length, 1);
});

test('cleanTelegramUsername normalizes valid handles and rejects invalid values', () => {
  assert.strictEqual(cleanTelegramUsername('@him_sreyneang'), 'him_sreyneang');
  assert.strictEqual(cleanTelegramUsername('him_sreyneang'), 'him_sreyneang');
  assert.strictEqual(cleanTelegramUsername('https://t.me/him_sreyneang?start=1'), 'him_sreyneang');
  assert.strictEqual(cleanTelegramUsername(''), '');
  assert.strictEqual(cleanTelegramUsername('   '), '');
  assert.strictEqual(cleanTelegramUsername('ab'), '');
  assert.strictEqual(cleanTelegramUsername('bad username'), '');
});

test('processTelegramUpdate /start: concurrent & sequential duplicate update_id sends exactly ONE welcome message', async () => {
  const claimed = new Set<string>();
  const sentCalls: Array<{ chatId: string; text: string; replyMarkup: any; parseMode: any }> = [];
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    isEnabled: true,
  };

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    sendMessage: async (_token, chatId, text, replyMarkup, parseMode) => {
      await new Promise((r) => setTimeout(r, 15));
      sentCalls.push({ chatId, text, replyMarkup, parseMode });
      return { ok: true, result: { message_id: 101 } };
    },
  };

  const updateId = 900001001;
  const startUpdate = {
    update_id: updateId,
    message: {
      message_id: 1,
      chat: { id: 542109876, type: 'private' },
      text: '/start',
    },
  };

  // Simulate concurrent webhook + polling race with same update_id
  const [res1, res2] = await Promise.all([
    processTelegramUpdate(startUpdate, 'dummy-token', deps),
    processTelegramUpdate(startUpdate, 'dummy-token', deps),
  ]);

  assert.strictEqual(res1, true);
  assert.strictEqual(res2, false);
  assert.strictEqual(sentCalls.length, 1, 'Concurrent duplicate update_id must send exactly ONE welcome message');

  // Sequential replay of same update_id
  const res3 = await processTelegramUpdate(startUpdate, 'dummy-token', deps);
  assert.strictEqual(res3, false);
  assert.strictEqual(sentCalls.length, 1, 'Sequential duplicate update_id must NOT resend');

  // Verify exact message format and vertical 2 buttons
  assert.strictEqual(sentCalls[0].chatId, '542109876');
  assert.strictEqual(sentCalls[0].parseMode, 'HTML');
  assert.ok(sentCalls[0].text.includes('<code>542109876</code>'));
  assert.deepStrictEqual(sentCalls[0].replyMarkup.inline_keyboard, [
    [{ text: '📋 Copy ID', copy_text: { text: '542109876' } }],
    [{ text: 'Call Me', url: 'https://t.me/him_sreyneang' }],
  ]);

  // Distinct update_id for a second /start triggers a new welcome message
  const secondStartUpdate = {
    update_id: 900001002,
    message: {
      message_id: 2,
      chat: { id: 542109876, type: 'private' },
      text: '/start',
    },
  };
  const res4 = await processTelegramUpdate(secondStartUpdate, 'dummy-token', deps);
  assert.strictEqual(res4, true);
  assert.strictEqual(sentCalls.length, 2, 'New /start with distinct update_id must send one new welcome message');
});

test('processTelegramUpdate /start: atomic pre-send claim prevents duplicate retries on same update_id while allowing a fresh manual /start retry', async () => {
  const claimed = new Set<string>();
  let attempt = 0;

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => null,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const key = String(id);
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
    sendMessage: async () => {
      attempt++;
      if (attempt === 1) {
        return { ok: false, error_code: 502, description: 'Temporary Telegram gateway timeout' };
      }
      return { ok: true, result: { message_id: 202 } };
    },
  };

  const firstFailedUpdate = {
    update_id: 900002001,
    message: {
      message_id: 10,
      chat: { id: 777888999, type: 'private' },
      text: '/start',
    },
  };

  const firstAttempt = await processTelegramUpdate(firstFailedUpdate, 'dummy-token', deps);
  assert.strictEqual(firstAttempt, false, 'Failed sendMessage must return false');
  assert.strictEqual(
    claimed.has('900002001'),
    true,
    'Atomic pre-send claim must claim update_id before sending to prevent multi-instance duplicates'
  );

  // Duplicate webhook retry of the same update_id must not resend
  const sameUpdateReplay = await processTelegramUpdate(firstFailedUpdate, 'dummy-token', deps);
  assert.strictEqual(sameUpdateReplay, false, 'Duplicate retry of claimed update_id must be suppressed');
  assert.strictEqual(attempt, 1);

  // Fresh manual /start (new update_id) succeeds cleanly because inFlightStartChats was released in finally
  const freshRetryUpdate = {
    update_id: 900002002,
    message: {
      message_id: 11,
      chat: { id: 777888999, type: 'private' },
      text: '/start',
    },
  };
  const retryAttempt = await processTelegramUpdate(freshRetryUpdate, 'dummy-token', deps);
  assert.strictEqual(retryAttempt, true, 'Fresh manual /start retry must succeed cleanly');
  assert.strictEqual(claimed.has('900002002'), true, 'Successful fresh retry must claim its update_id');
  assert.strictEqual(attempt, 2);
});

test('processTelegramUpdate legacy copy_id & copy_code callbacks: never send extra Chat ID message and instruct user to /start', async () => {
  const claimed = new Set<string>();
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const sentMessages: Array<{ chatId: string; text: string; parseMode: any }> = [];

  const deps: TelegramUpdateDeps = {
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    answerCallback: async (_token, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_token, chatId, text, _markup, parseMode) => {
      sentMessages.push({ chatId, text, parseMode });
      return { ok: true, result: { message_id: 303 } };
    },
  };

  const copyUpdate = {
    update_id: 900003001,
    callback_query: {
      id: 'cb_12345',
      from: { id: 542109876, username: 'employee_user' },
      data: 'copy_id:542109876',
    },
  };

  const handled = await processTelegramUpdate(copyUpdate, 'dummy-token', deps);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentMessages.length, 0, 'Must NEVER send a separate Chat ID message');
  assert.strictEqual(callbackAnswers.length, 1);
  assert.strictEqual(callbackAnswers[0].showAlert, true);
  assert.ok(callbackAnswers[0].text?.includes('/start'));
  assert.ok(!callbackAnswers[0].text?.toLowerCase().includes('copied to clipboard'));
  assert.strictEqual(claimed.has('900003001'), true);

  const legacyUpdate = {
    update_id: 900003002,
    callback_query: {
      id: 'cb_legacy',
      from: { id: 888999000 },
      message: { chat: { id: 888999000 } },
      data: 'copy_code:888999000',
    },
  };

  const legacyHandled = await processTelegramUpdate(legacyUpdate, 'dummy-token', deps);
  assert.strictEqual(legacyHandled, true);
  assert.strictEqual(sentMessages.length, 0, 'Legacy copy_code must also NEVER send extra messages');
  assert.strictEqual(callbackAnswers.length, 2);
  assert.strictEqual(claimed.has('900003002'), true);
});

test('Compact Salary Confirmation UX: prompt, Cancel, Final Confirm (summary & detail), and duplicate protection', async () => {
  const claimed = new Set<string>();
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    isEnabled: true,
  };

  const store = new Map<string, PayrollRecord>();
  const confirmationRecords = new Map<string, any>();

  const baseRecord: PayrollRecord = {
    id: '2026-11_EMP001',
    payrollRecordId: '2026-11_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2026-11',
    employeeName: 'Sokha Meng',
    position: 'Engineer',
    telegramChatId: '542109876',
    netSalary: 1850.5,
    salaryFields: {},
    messageStatus: 'sent',
    telegramMessageId: 500,
    confirmationStatus: 'pending',
    createdDate: '2026-11-10T00:00:00.000Z',
    updatedDate: '2026-11-10T00:00:00.000Z',
  };
  store.set(baseRecord.payrollRecordId, { ...baseRecord });

  let seqLock = Promise.resolve();
  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const editedMarkups: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const deletedMessages: Array<{ chatId: string; messageId: number }> = [];

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => {
      const r = store.get(id);
      return r ? { ...r } : null;
    },
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      let outcome!: any;
      seqLock = seqLock.then(async () => {
        const rec = store.get(recordId);
        if (!rec) {
          outcome = { status: 'not_found' };
          return;
        }
        if (rec.telegramChatId !== chatId) {
          outcome = { status: 'unauthorized' };
          return;
        }
        if (rec.confirmationStatus === 'confirmed') {
          outcome = { status: 'already_confirmed', record: { ...rec } };
          return;
        }
        const now = '2026-11-13T10:00:00.000Z';
        const updated: PayrollRecord = {
          ...rec,
          confirmationStatus: 'confirmed',
          confirmedAt: now,
          confirmedByChatId: chatId,
          updatedDate: now,
        };
        store.set(recordId, updated);
        confirmationRecords.set(`conf_${recordId}`, {
          confirmationId: `conf_${recordId}`,
          payrollRecordId: recordId,
          confirmedAt: now,
        });
        outcome = { status: 'confirmed', record: updated };
      });
      await seqLock;
      return outcome;
    },
    answerCallback: async (_token, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_token, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 700 + sentMessages.length } };
    },
    editMessageReplyMarkup: async (_token, chatId, messageId, replyMarkup) => {
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true };
    },
    deleteMessage: async (_token, chatId, messageId) => {
      deletedMessages.push({ chatId, messageId });
      return { ok: true };
    },
  };

  // 1. Clicking "✅ Confirm" on Salary Information message sends ONLY the short prompt with [Confirm, Cancel]
  const firstClickRes = await processTelegramUpdate(
    {
      update_id: 900004001,
      callback_query: {
        id: 'cb_c1',
        from: { id: 542109876 },
        message: {
          message_id: 500,
          chat: { id: 542109876 },
          reply_markup: buildSalaryInlineKeyboard('2026-11_EMP001', hrContact, false),
        },
        data: 'confirm:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(firstClickRes, true);
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmationStatus, 'pending', 'First click must NOT confirm yet');
  assert.strictEqual(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes('<b>សូមពិនិត្យ និងបញ្ជាក់ប្រាក់ខែអ្នក</b>'));
  assert.ok(sentMessages[0].text.includes('<b>ប្រាក់ខែ:</b> 11-2026'));
  assert.ok(!sentMessages[0].text.includes('ខែប្រាក់ខែ:'));
  assert.ok(!sentMessages[0].text.includes('November 2026'));
  assert.ok(sentMessages[0].text.includes('<b>ប្រាក់ខែសុទ្ធ:</b> $1,850.50'));
  assert.ok(!sentMessages[0].text.includes('$1,850.50 USD'));
  assert.equal(sentMessages[0].text.includes('៖'), false);
  assert.ok(sentMessages[0].text.includes('សូមចុច "យល់ព្រម" ប្រសិនបើត្រឹមត្រូវ'));
  assert.ok(!sentMessages[0].text.includes('Hello Sokha'), 'Must not render the old verbose confirmation page');
  assert.deepStrictEqual(sentMessages[0].replyMarkup.inline_keyboard, [
    [
      { text: 'បោះបង់', callback_data: 'cc:2026-11_EMP001' },
      { text: 'យល់ព្រម', callback_data: 'cf:1:500:2026-11_EMP001' },
    ],
  ]);

  // 2. Clicking "Cancel" deletes the temporary prompt, leaves salary pending, leaves original message untouched
  const cancelRes = await processTelegramUpdate(
    {
      update_id: 900004002,
      callback_query: {
        id: 'cb_cancel',
        from: { id: 542109876 },
        message: {
          message_id: 701,
          chat: { id: 542109876 },
        },
        data: 'cc:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(cancelRes, true);
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmationStatus, 'pending', 'Cancel must keep salary pending');
  assert.strictEqual(deletedMessages.length, 1);
  assert.deepStrictEqual(deletedMessages[0], { chatId: '542109876', messageId: 701 });
  assert.strictEqual(editedMarkups.length, 0, 'Cancel must not modify original salary message');
  assert.strictEqual(sentMessages.length, 1, 'Cancel must not send any extra message');

  // 3. Re-click Confirm -> click final Confirm (and simulate concurrent duplicate final click!)
  await processTelegramUpdate(
    {
      update_id: 900004003,
      callback_query: {
        id: 'cb_c2',
        from: { id: 542109876 },
        message: {
          message_id: 500,
          chat: { id: 542109876 },
          reply_markup: buildSalaryInlineKeyboard('2026-11_EMP001', hrContact, false),
        },
        data: 'confirm:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sentMessages.length, 2);

  const [finalRes1, finalRes2] = await Promise.all([
    processTelegramUpdate(
      {
        update_id: 900004004,
        callback_query: {
          id: 'cb_final_1',
          from: { id: 542109876 },
          message: { message_id: 702, chat: { id: 542109876 } },
          data: 'cf:1:500:2026-11_EMP001',
        },
      },
      'dummy-token',
      deps
    ),
    processTelegramUpdate(
      {
        update_id: 900004005,
        callback_query: {
          id: 'cb_final_2',
          from: { id: 542109876 },
          message: { message_id: 702, chat: { id: 542109876 } },
          data: 'cf:1:500:2026-11_EMP001',
        },
      },
      'dummy-token',
      deps
    ),
  ]);

  assert.strictEqual(finalRes1, true);
  assert.strictEqual(finalRes2, true);
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmationStatus, 'confirmed');
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmedAt, '2026-11-13T10:00:00.000Z');
  assert.strictEqual(confirmationRecords.size, 1, 'Must create exactly ONE confirmation record');
  assert.strictEqual(sentMessages.length, 2, 'Must NOT send separate Salary Confirmed message');
  assert.strictEqual(deletedMessages.length, 2, 'Must remove temporary prompt message 702');
  assert.deepStrictEqual(deletedMessages[1], { chatId: '542109876', messageId: 702 });

  // Original message 500 updated in-place to [ព័ត៌មានលម្អិត, ✅ បានយល់ព្រម] + [ទាក់ទង HR]
  assert.strictEqual(editedMarkups.length, 1);
  assert.strictEqual(editedMarkups[0].messageId, 500);
  assert.deepStrictEqual(editedMarkups[0].replyMarkup.inline_keyboard, [
    [
      { text: 'ព័ត៌មានលម្អិត', callback_data: 'detail:2026-11_EMP001' },
      { text: '✅ បានយល់ព្រម', callback_data: 'confirmed_done:2026-11_EMP001' },
    ],
    [{ text: 'ទាក់ទង HR', url: 'https://t.me/him_sreyneang' }],
  ]);

  // Duplicate callback received Khmer alert-only response
  const dupAlert = callbackAnswers.find((c) => c.id === 'cb_final_2');
  assert.deepStrictEqual(dupAlert, {
    id: 'cb_final_2',
    text: 'ប្រាក់ខែនេះត្រូវបានបញ្ជាក់រួចហើយ។',
    showAlert: true,
  });

  // 4. Clicking Confirm or ✅ Confirmed again shows alert ONLY, zero new messages, zero edits
  await processTelegramUpdate(
    {
      update_id: 900004006,
      callback_query: {
        id: 'cb_already_1',
        from: { id: 542109876 },
        message: { message_id: 500, chat: { id: 542109876 } },
        data: 'confirm:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );
  await processTelegramUpdate(
    {
      update_id: 900004007,
      callback_query: {
        id: 'cb_already_2',
        from: { id: 542109876 },
        message: { message_id: 500, chat: { id: 542109876 } },
        data: 'confirmed_done:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );

  assert.deepStrictEqual(callbackAnswers.find((c) => c.id === 'cb_already_1'), {
    id: 'cb_already_1',
    text: 'ប្រាក់ខែនេះត្រូវបានបញ្ជាក់រួចហើយ។',
    showAlert: true,
  });
  assert.deepStrictEqual(callbackAnswers.find((c) => c.id === 'cb_already_2'), {
    id: 'cb_already_2',
    text: 'ប្រាក់ខែនេះត្រូវបានបញ្ជាក់រួចហើយ។',
    showAlert: true,
  });
  assert.strictEqual(sentMessages.length, 2, 'Already-confirmed clicks must NOT send any new message');
  assert.strictEqual(editedMarkups.length, 1, 'Already-confirmed clicks must NOT edit original message');
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmedAt, '2026-11-13T10:00:00.000Z');
});

test('Confirming from SALARY DETAILS STATEMENT preserves detail-only keyboard layout & blocks unauthorized Chat IDs', async () => {
  const claimed = new Set<string>();
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    isEnabled: true,
  };
  const record: PayrollRecord = {
    id: '2026-11_EMP002',
    payrollRecordId: '2026-11_EMP002',
    employeeId: 'EMP002',
    payrollMonth: '2026-11',
    employeeName: 'Dara Chan',
    position: 'HR',
    telegramChatId: '654321987',
    netSalary: 1400,
    salaryFields: {},
    messageStatus: 'sent',
    telegramMessageId: 600,
    confirmationStatus: 'pending',
    createdDate: '2026-11-10T00:00:00.000Z',
    updatedDate: '2026-11-10T00:00:00.000Z',
  };

  const editedMarkups: any[] = [];
  const callbackAnswers: any[] = [];
  const sentMessages: any[] = [];

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      if (record.telegramChatId !== chatId) return { status: 'unauthorized' };
      record.confirmationStatus = 'confirmed';
      record.confirmedAt = '2026-11-13T10:05:00.000Z';
      return { status: 'confirmed', record };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 801 } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true };
    },
    deleteMessage: async () => ({ ok: true }),
  };

  // Unauthorized Chat ID cannot confirm or cancel another employee's record
  await processTelegramUpdate(
    {
      update_id: 900005001,
      callback_query: {
        id: 'cb_unauth',
        from: { id: 999999999 },
        message: { message_id: 600, chat: { id: 999999999 } },
        data: 'cf:0:600:2026-11_EMP002',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'pending');
  assert.strictEqual(callbackAnswers[0].showAlert, true);
  assert.ok(callbackAnswers[0].text.includes('Security Verification Failed'));

  // Authorized employee clicks Confirm on SALARY DETAILS STATEMENT (message 600, no detail button)
  await processTelegramUpdate(
    {
      update_id: 900005002,
      callback_query: {
        id: 'cb_det_prompt',
        from: { id: 654321987 },
        message: {
          message_id: 600,
          chat: { id: 654321987 },
          reply_markup: buildSalaryDetailInlineKeyboard('2026-11_EMP002', hrContact, false),
        },
        data: 'confirm:2026-11_EMP002',
      },
    },
    'dummy-token',
    deps
  );

  // Prompt should encode hasDetailBtn = 0 with Cancel (បោះបង់) LEFT and Confirm (យល់ព្រម) RIGHT
  assert.ok(sentMessages[1].text.includes('<b>សូមពិនិត្យ និងបញ្ជាក់ប្រាក់ខែអ្នក</b>'));
  assert.ok(sentMessages[1].text.includes('<b>ប្រាក់ខែ:</b> 11-2026'));
  assert.ok(!sentMessages[1].text.includes('ខែប្រាក់ខែ:'));
  assert.ok(sentMessages[1].text.includes('<b>ប្រាក់ខែសុទ្ធ:</b> $1,400.00'));
  assert.equal(sentMessages[1].text.includes('៖'), false);
  assert.deepStrictEqual(sentMessages[1].replyMarkup.inline_keyboard, [
    [
      { text: 'បោះបង់', callback_data: 'cc:2026-11_EMP002' },
      { text: 'យល់ព្រម', callback_data: 'cf:0:600:2026-11_EMP002' },
    ],
  ]);

  // Final confirm from detail prompt
  await processTelegramUpdate(
    {
      update_id: 900005003,
      callback_query: {
        id: 'cb_det_final',
        from: { id: 654321987 },
        message: { message_id: 801, chat: { id: 654321987 } },
        data: 'cf:0:600:2026-11_EMP002',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(record.confirmationStatus, 'confirmed');
  assert.strictEqual(editedMarkups.length, 1);
  assert.deepStrictEqual(editedMarkups[0].replyMarkup.inline_keyboard, [
    [{ text: '✅ បានយល់ព្រម', callback_data: 'confirmed_done:2026-11_EMP002' }],
    [{ text: 'ទាក់ទង HR', url: 'https://t.me/him_sreyneang' }],
  ]);
});

test('parseConfirmFinalPayload & compact keyboard respect 64-byte Telegram callback_data limit', () => {
  assert.deepStrictEqual(parseConfirmFinalPayload('1:500:2026-11_EMP001'), {
    recordId: '2026-11_EMP001',
    origMsgId: 500,
    hasDetailBtn: true,
  });
  assert.deepStrictEqual(parseConfirmFinalPayload('0:600:2026-11_EMP002'), {
    recordId: '2026-11_EMP002',
    origMsgId: 600,
    hasDetailBtn: false,
  });
  assert.deepStrictEqual(parseConfirmFinalPayload('2026-11_EMP001'), {
    recordId: '2026-11_EMP001',
    origMsgId: undefined,
    hasDetailBtn: true,
  });

  const kb = buildCompactConfirmPromptKeyboard('2026-11_EMP001', 500, true);
  assert.ok(new TextEncoder().encode(kb.inline_keyboard[0][0].callback_data).length <= 64);
  assert.ok(new TextEncoder().encode(kb.inline_keyboard[0][1].callback_data).length <= 64);
});

test('sanitizeTelegramLog redacts bot tokens and bearer authorization headers', () => {
  const raw = 'Error calling https://api.telegram.org/bot123456789:AAHxyz_SecretToken12345678/sendMessage with Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig';
  const safe = sanitizeTelegramLog(raw);
  assert.ok(!safe.includes('123456789:AAHxyz_SecretToken12345678'));
  assert.ok(!safe.includes('eyJhbGciOiJSUzI1NiJ9'));
  assert.ok(safe.includes('bot[REDACTED]'));
  assert.ok(safe.includes('Bearer [REDACTED]'));
});

test('Telegram poller backoff and transient fetch-failure handling prevent warning spam and preserve offset safety', async () => {
  assert.equal(isTransientNetworkError(new TypeError('fetch failed')), true);
  assert.equal(isTransientNetworkError({ name: 'TimeoutError', message: 'The operation was aborted due to timeout' }), true);
  assert.equal(isTransientNetworkError(new Error('401 Unauthorized')), false);

  assert.equal(computePollerBackoffMs(0), 0);
  assert.equal(computePollerBackoffMs(1), 5000);
  assert.equal(computePollerBackoffMs(2), 10000);
  assert.equal(computePollerBackoffMs(3), 20000);
  assert.equal(computePollerBackoffMs(10), 60000);

  // When getWebhookInfo hits a network error, getUpdates must NOT be called in the same tick
  let getUpdatesCalled = false;
  const webhookNetRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: true }),
    fetchUpdates: async () => {
      getUpdatesCalled = true;
      return { ok: true, result: [] };
    },
  });
  assert.equal(webhookNetRes.status, 'transient_error');
  assert.equal(getUpdatesCalled, false);

  // When getUpdates throws TypeError('fetch failed'), returns transient_error cleanly
  const fetchErrRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(fetchErrRes.status, 'transient_error');

  // When an update fails delivery, lastUpdateId does NOT advance; when it succeeds, offset advances
  let offset = 100;
  const failUpdateRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({ ok: true, result: [{ update_id: 101 }] }),
    handleUpdate: async () => false,
    isClaimedInMemory: () => false,
    isProcessedInFirestore: async () => false,
    getLastUpdateId: () => offset,
    setLastUpdateId: (id) => {
      offset = id;
    },
  });
  assert.equal(failUpdateRes.status, 'ok');
  assert.equal(offset, 100);

  const okUpdateRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({ ok: true, result: [{ update_id: 101 }] }),
    handleUpdate: async () => true,
    isClaimedInMemory: () => true,
    isProcessedInFirestore: async () => true,
    getLastUpdateId: () => offset,
    setLastUpdateId: (id) => {
      offset = id;
    },
  });
  assert.equal(okUpdateRes.status, 'ok');
  assert.equal(offset, 101);

  // When getUpdates returns HTTP 409 due to an active webhook, skip cleanly
  const webhookConflictRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({
      ok: false,
      status: 409,
      description: "Conflict: can't use getUpdates method while webhook is active",
    }),
  });
  assert.equal(webhookConflictRes.status, 'skipped');

  // When getUpdates returns HTTP 409 due to another poller instance, back off as transient_error
  const pollerConflictRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({
      ok: false,
      status: 409,
      description: 'Conflict: terminated by other getUpdates request',
    }),
  });
  assert.equal(pollerConflictRes.status, 'transient_error');
});

test('Telegram confirmation prompt & salary details use clean $ currency format without USD suffix and sync structured overtime + dynamic optional allowances', () => {
  const promptText = buildCompactConfirmPromptText({ payrollMonth: '2026-11', netSalary: 1234.5 });
  assert.ok(promptText.includes('$1,234.50'));
  assert.ok(!promptText.includes('USD'));

  const record: PayrollRecord = {
    payrollRecordId: '2026-11_EMP777',
    employeeId: 'EMP777',
    payrollMonth: '2026-11',
    employeeName: 'Vannak Dara',
    position: 'Operations',
    telegramChatId: '542109876',
    netSalary: 1095,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 1000,
      'Performance Bonus': 60, // Imported Excel alias column title
      [PAYROLL_KEYS.HOLIDAY_PAY]: null, // Empty -> hidden
      [PAYROLL_KEYS.OTHER_ALLOWANCES]: '', // Empty -> hidden
    },
    overtimeRecords: [
      {
        id: 'ot_1',
        type: 'Regular Overtime / ថែមម៉ោងធម្មតា',
        unit: 'hour',
        quantity: 5,
        rate: 3,
        total: 15,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      {
        id: 'ot_2',
        type: 'Weekend Support',
        unit: 'day',
        quantity: 1,
        rate: 20,
        total: 20,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ],
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  };

  const msg = formatTelegramSalaryDetails(record);
  assert.equal(msg.includes('៖'), false, 'Telegram salary details must use English colon ":" only');
  assert.ok(!msg.includes('USD'), 'Telegram salary details must not append USD suffix after $');
  assert.ok(!msg.includes('5 Hours × $3.00 = $15.00'), 'Must hide individual overtime calculations');
  assert.ok(!msg.includes('1 Day × $20.00 = $20.00'), 'Must hide individual overtime calculations');
  assert.ok(!msg.includes('Weekend Support'), 'Must hide individual overtime item names');
  assert.ok(!msg.includes('Regular Overtime'), 'Must hide individual overtime item names');
  assert.ok(msg.includes('ថែមម៉ោង: $35.00'));
  assert.ok(!msg.includes('Performance Bonus'), 'Must hide individual allowance items in Telegram');
  assert.ok(!msg.includes('Holiday Pay'));
  assert.ok(!msg.includes('Other Allowances'));
  assert.ok(msg.includes('ប្រាក់ខែទទួលបាន: $1,000.00'));
  assert.ok(msg.includes('ប្រាក់ឧបត្ថម្ភ: $60.00'));
  assert.ok(msg.includes('<b>ប្រាក់ចំណូលសរុប: $1,095.00</b>'));
  assert.ok(msg.includes('ប្រាក់ចំណូលសរុប: $1,095.00'));
  assert.ok(msg.includes('ប្រាក់ខែសុទ្ធ (Net Salary): $1,095.00'));
});

test('Telegram Salary Notification & Detail Scenarios 1-9: complete, no OT, day+hour OT, custom items, empty deductions, zero attendance, no HR contact, confirmed', async () => {
  const hrContact: HrContactSettings = {
    displayName: 'HR Support',
    telegramUsername: '@primeway_hr',
    isEnabled: true,
  };

  // Scenario 1: Complete salary info (main notification + detailed breakdown A-D + 3 Khmer buttons)
  const fullCalc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 800,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 50,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
      [PAYROLL_KEYS.SALARY_TAX]: 24,
    },
    {
      overtimeRecords: [
        { id: 'ot_d', type: 'Holiday OT', unit: 'day', quantity: 2, rate: 30, total: 60, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
        { id: 'ot_h', type: 'Night OT', unit: 'hour', quantity: 4, rate: 5, total: 20, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
      ],
      customAllowances: [
        { id: 'ca_1', label: 'ប្រាក់ឧបត្ថម្ភអាហារ', amount: 35, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
      ],
      customDeductions: [
        { id: 'cd_1', label: 'Uniform Fee', amount: 10, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
      ],
      forceCalculateTotals: true,
    }
  );

  const emp1: Employee = {
    employeeId: 'EMP101',
    employeeName: 'Sophea Chan',
    position: 'Accountant',
    department: 'Finance',
    abaAccount: '001234567',
    abaAccountName: 'CHAN SOPHEA',
    telegramUsername: '@sophea_chan',
    telegramChatId: '111222333',
    status: 'active',
    createdDate: '2026-01-01',
    updatedDate: '2026-11-01',
  };

  const rec1: PayrollRecord = {
    payrollRecordId: '2026-11_EMP101',
    employeeId: 'EMP101',
    payrollMonth: '2026-11',
    employeeName: 'Sophea Chan',
    position: 'Accountant',
    telegramChatId: '111222333',
    netSalary: fullCalc.netSalary,
    salaryFields: fullCalc.salaryFields,
    overtimeRecords: fullCalc.overtimeRecords,
    customAllowances: fullCalc.customAllowances,
    customDeductions: fullCalc.customDeductions,
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };

  const mainNotif = formatTelegramSalaryNotification(rec1, { employee: emp1 });
  assert.equal(mainNotif.includes('៖'), false);
  assert.ok(mainNotif.includes('សួស្តី <b>Sophea Chan</b>'));
  assert.ok(mainNotif.includes('• ប្រាក់ខែ: 11-2026'));
  assert.ok(!mainNotif.includes('ខែប្រាក់ខែ:'));
  assert.ok(!mainNotif.includes('November 2026'));
  assert.ok(mainNotif.includes('<code>EMP101</code>'));
  assert.ok(mainNotif.includes('Accountant'));
  assert.ok(mainNotif.includes('$925.00'));
  assert.ok(!mainNotif.includes('USD'));
  assert.ok(
    mainNotif.includes('សូមពិនិត្យព័ត៌មានប្រាក់ខែរបស់អ្នក រួចចុច «យល់ព្រម» ប្រសិនបើត្រឹមត្រូវ'),
    'Main notification must display exact approved Khmer instruction'
  );
  assert.ok(!mainNotif.includes('ប្រាក់ខែគោល:'), 'Main notification must NOT include full breakdown');
  assert.ok(!mainNotif.includes('001234567'), 'Main notification must stay short without ABA details');

  const kb1 = buildSalaryInlineKeyboard(rec1.payrollRecordId, hrContact, false);
  assert.deepStrictEqual(kb1.inline_keyboard, [
    [
      { text: 'ព័ត៌មានលម្អិត', callback_data: 'detail:2026-11_EMP101' },
      { text: 'យល់ព្រម', callback_data: 'confirm:2026-11_EMP101' },
    ],
    [{ text: 'ទាក់ទង HR', url: 'https://t.me/primeway_hr' }],
  ]);

  const detail1 = formatTelegramSalaryDetails(rec1, 'November 2026', { employee: emp1 });
  assert.equal(detail1.includes('៖'), false);
  // Section A
  assert.ok(detail1.includes('<b>A. ព័ត៌មានបុគ្គលិក</b>'));
  assert.ok(detail1.includes('• ប្រាក់ខែ: 11-2026'));
  assert.ok(!detail1.includes('ខែប្រាក់ខែ:'));
  assert.ok(!detail1.includes('November 2026'));
  assert.ok(detail1.includes('ABA Account: <code>******4567</code>'));
  assert.ok(!detail1.includes('001234567'), 'Full ABA account must be masked in Telegram');
  assert.ok(detail1.includes('ឈ្មោះគណនី ABA: CHAN SOPHEA'));
  // Section B (Scenario 3: day + hour OT summed, no OT days/hours/rates/line items, no Daily Wage)
  assert.ok(detail1.includes('<b>B. ប្រាក់ចំណូល</b>'));
  assert.ok(detail1.includes('ប្រាក់ខែគោល: $800.00'));
  assert.ok(detail1.includes('វត្តមាន: 26 / 26 ថ្ងៃ'));
  assert.ok(detail1.includes('ប្រាក់ខែទទួលបាន: $800.00'));
  assert.ok(detail1.includes('ថែមម៉ោង: $80.00'));
  assert.ok(!detail1.includes('Holiday OT'));
  assert.ok(!detail1.includes('Night OT'));
  assert.ok(!detail1.includes('$30.77')); // Hidden daily wage (800/26)
  assert.ok(!detail1.includes('$30.00')); // Hidden OT day rate
  assert.ok(!detail1.includes('$5.00')); // Hidden OT hour rate
  // Scenario 4 & 5: Allowances display total ONLY; Deductions display all itemized entries
  assert.ok(!detail1.includes('ប្រាក់ឧបត្ថម្ភអាហារ'));
  assert.ok(detail1.includes('ប្រាក់ឧបត្ថម្ភ: $85.00'));
  assert.ok(detail1.includes('<b>ប្រាក់ចំណូលសរុប: $965.00</b>'));
  assert.ok(detail1.includes('<b>C. ការកាត់ប្រាក់</b>'));
  assert.ok(detail1.includes('Uniform Fee: $10.00'));
  assert.ok(detail1.includes('<b>ការកាត់ប្រាក់សរុប: $40.00</b>'));
  // Section D
  assert.ok(detail1.includes('<b>D. សរុបប្រាក់ខែ</b>'));
  assert.ok(detail1.includes('ប្រាក់ចំណូលសរុប: $965.00'));
  assert.ok(detail1.includes('ការកាត់ប្រាក់សរុប: -$40.00'));
  assert.ok(detail1.includes('💰 <b>ប្រាក់ខែសុទ្ធ (Net Salary): $925.00</b>'));

  // Scenario 2 & 6: No overtime & empty optional deduction fields
  const noOtNoDedCalc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 600,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: null,
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: '',
      [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 0,
    },
    { forceCalculateTotals: true }
  );
  const rec2: PayrollRecord = {
    ...rec1,
    payrollRecordId: '2026-11_EMP102',
    employeeId: 'EMP102',
    netSalary: noOtNoDedCalc.netSalary,
    salaryFields: noOtNoDedCalc.salaryFields,
    overtimeRecords: [],
    customAllowances: [],
    customDeductions: [],
  };
  const detail2 = formatTelegramSalaryDetails(rec2);
  assert.ok(!detail2.includes('ថែមម៉ោង:'), 'Must hide overtime when 0');
  assert.ok(!detail2.includes('<b>C. ការកាត់ប្រាក់</b>'), 'Must hide empty deductions section');
  assert.ok(!detail2.includes('$0.00'), 'Must NOT display $0.00 for empty optional fields');

  // Scenario 7: Zero actual attendance (0 attendance stays visible; earned basic is $0.00)
  const zeroAttCalc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 520,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 0,
    },
    { forceCalculateTotals: true }
  );
  const recZeroAtt: PayrollRecord = {
    ...rec1,
    payrollRecordId: '2026-11_EMP103',
    employeeId: 'EMP103',
    netSalary: zeroAttCalc.netSalary,
    salaryFields: zeroAttCalc.salaryFields,
    overtimeRecords: [],
    customAllowances: [],
    customDeductions: [],
  };
  const detailZeroAtt = formatTelegramSalaryDetails(recZeroAtt);
  assert.ok(detailZeroAtt.includes('វត្តមាន: 0 / 26 ថ្ងៃ'));
  assert.ok(detailZeroAtt.includes('ប្រាក់ខែទទួលបាន: $0.00'));
  assert.ok(detailZeroAtt.includes('ប្រាក់ខែសុទ្ធ (Net Salary): $0.00'));

  // Scenario 8: No HR contact configured (disabled / missing / null)
  assert.strictEqual(buildSalaryInlineKeyboard('2026-11_EMP101', null, false).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryDetailInlineKeyboard('2026-11_EMP101', { displayName: 'HR', telegramUsername: '', isEnabled: true }, false).inline_keyboard.length, 1);

  // Scenario 9: Already confirmed salary shows ✅ បានយល់ព្រម & blocks duplicate confirmation
  const kbConfirmed = buildSalaryInlineKeyboard('2026-11_EMP101', hrContact, true);
  assert.deepStrictEqual(kbConfirmed.inline_keyboard[0][1], {
    text: '✅ បានយល់ព្រម',
    callback_data: 'confirmed_done:2026-11_EMP101',
  });
});

test('Scenario 10: Two employees receive isolated private notifications & details and cross-employee access is blocked', async () => {
  const empA: Employee = {
    employeeId: 'EMP_A',
    employeeName: 'Dara Pov',
    position: 'Supervisor',
    abaAccount: '111000111',
    abaAccountName: 'POV DARA',
    telegramUsername: '@dara_pov',
    telegramChatId: '100000001',
    status: 'active',
    createdDate: '2026-01-01',
    updatedDate: '2026-11-01',
  };
  const empB: Employee = {
    employeeId: 'EMP_B',
    employeeName: 'Kosal Nhem',
    position: 'Driver',
    abaAccount: '222000222',
    abaAccountName: 'NHEM KOSAL',
    telegramUsername: '@kosal_nhem',
    telegramChatId: '200000002',
    status: 'active',
    createdDate: '2026-01-01',
    updatedDate: '2026-11-01',
  };

  const recA: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_A',
    employeeId: 'EMP_A',
    payrollMonth: '2026-11',
    employeeName: 'Dara Pov',
    position: 'Supervisor',
    telegramChatId: '100000001',
    netSalary: 1200,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 1200,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };
  const recB: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_B',
    employeeId: 'EMP_B',
    payrollMonth: '2026-11',
    employeeName: 'Kosal Nhem',
    position: 'Driver',
    telegramChatId: '200000002',
    netSalary: 650,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 650,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };

  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const editedMarkups: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const claimed = new Set<string>();

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => null,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => {
      if (id === recA.payrollRecordId) return { ...recA };
      if (id === recB.payrollRecordId) return { ...recB };
      return null;
    },
    getEmployee: async (employeeId) => {
      if (employeeId === 'EMP_A') return empA;
      if (employeeId === 'EMP_B') return empB;
      return null;
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: sentMessages.length + 10 } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true };
    },
  };

  // Employee A taps detail for their own record
  await processTelegramUpdate(
    {
      update_id: 910000001,
      callback_query: {
        id: 'cb_empA',
        from: { id: 100000001 },
        message: { message_id: 1, chat: { id: 100000001 } },
        data: 'detail:2026-11_EMP_A',
      },
    },
    'dummy-token',
    deps
  );

  // Employee B taps detail for their own record
  await processTelegramUpdate(
    {
      update_id: 910000002,
      callback_query: {
        id: 'cb_empB',
        from: { id: 200000002 },
        message: { message_id: 2, chat: { id: 200000002 } },
        data: 'detail:2026-11_EMP_B',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(sentMessages.length, 2);
  assert.strictEqual(sentMessages[0].chatId, '100000001');
  assert.ok(sentMessages[0].text.includes('******0111'));
  assert.ok(!sentMessages[0].text.includes('111000111'));
  assert.ok(sentMessages[0].text.includes('POV DARA'));
  assert.ok(!sentMessages[0].text.includes('222000222'));
  assert.ok(!sentMessages[0].text.includes('******0222'));

  assert.strictEqual(sentMessages[1].chatId, '200000002');
  assert.ok(sentMessages[1].text.includes('******0222'));
  assert.ok(!sentMessages[1].text.includes('222000222'));
  assert.ok(sentMessages[1].text.includes('NHEM KOSAL'));
  assert.ok(!sentMessages[1].text.includes('111000111'));
  assert.ok(!sentMessages[1].text.includes('******0111'));
  assert.deepStrictEqual(editedMarkups, [
    { chatId: '100000001', messageId: 1, replyMarkup: { inline_keyboard: [] } },
    { chatId: '200000002', messageId: 2, replyMarkup: { inline_keyboard: [] } },
  ]);

  // Employee B tries to access Employee A's salary detail -> blocked
  await processTelegramUpdate(
    {
      update_id: 910000003,
      callback_query: {
        id: 'cb_cross',
        from: { id: 200000002 },
        message: { message_id: 2, chat: { id: 200000002 } },
        data: 'detail:2026-11_EMP_A',
      },
    },
    'dummy-token',
    deps
  );

  const crossAlert = callbackAnswers.find((c) => c.id === 'cb_cross');
  assert.strictEqual(crossAlert?.showAlert, true);
  assert.ok(crossAlert?.text?.includes('Security Verification Failed'));
  assert.ok(!sentMessages[2].text.includes('111000111'));
  assert.ok(!sentMessages[2].text.includes('******0111'));
  assert.ok(!sentMessages[2].text.includes('Dara Pov'));
});

test('MM-YYYY formatting across all Telegram messages and dual-entry Khmer confirmation popup workflow', async () => {
  assert.strictEqual(formatTelegramPayrollMonth('2026-12'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('2026-12-01'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('2026_12'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('2027-01'), '01-2027');
  assert.strictEqual(formatTelegramPayrollMonth('2027-1'), '01-2027');
  assert.strictEqual(formatTelegramPayrollMonth('2027-02'), '02-2027');
  assert.strictEqual(formatTelegramPayrollMonth('2027-10'), '10-2027');
  assert.strictEqual(formatTelegramPayrollMonth('December 2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('December, 2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('December-2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('Dec 2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('January 2027'), '01-2027');
  assert.strictEqual(formatTelegramPayrollMonth('February 2027'), '02-2027');
  assert.strictEqual(formatTelegramPayrollMonth('October 2027'), '10-2027');

  const promptText = buildCompactConfirmPromptText({ payrollMonth: 'December 2026', netSalary: 100 });
  assert.strictEqual(
    promptText,
    [
      '<b>សូមពិនិត្យ និងបញ្ជាក់ប្រាក់ខែអ្នក</b>',
      '',
      '<b>ប្រាក់ខែ:</b> 12-2026',
      '<b>ប្រាក់ខែសុទ្ធ:</b> $100.00',
      '',
      'សូមចុច "យល់ព្រម" ប្រសិនបើត្រឹមត្រូវ',
    ].join('\n')
  );
  assert.ok(!promptText.includes('December 2026'));
  const promptJan2027 = buildCompactConfirmPromptText({ payrollMonth: '2027-01', netSalary: 100 });
  assert.ok(promptJan2027.includes('<b>ប្រាក់ខែ:</b> 01-2027'));
  assert.ok(!promptJan2027.includes('ខែប្រាក់ខែ:'));

  // Main notification, details, and popup also convert empty payrollMonth via payrollRecordId prefix
  const fallbackRec: PayrollRecord = {
    payrollRecordId: '2026-12_EMP_FALLBACK',
    employeeId: 'EMP_FALLBACK',
    payrollMonth: '',
    employeeName: 'Dara Test',
    position: 'Staff',
    telegramChatId: '555666777',
    netSalary: 250,
    salaryFields: { [PAYROLL_KEYS.BASIC_SALARY]: 250 },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-12-01',
    updatedDate: '2026-12-01',
  };
  const fallbackMain = formatTelegramSalaryNotification(fallbackRec, { monthTitle: 'December 2026' });
  const fallbackDetail = formatTelegramSalaryDetails(fallbackRec, 'December 2026');
  assert.ok(fallbackMain.includes('12-2026') && !fallbackMain.includes('December 2026'));
  assert.ok(fallbackDetail.includes('12-2026') && !fallbackDetail.includes('December 2026'));

  const promptKb = buildCompactConfirmPromptKeyboard('2026-12_EMP_DUAL', 300, true);
  assert.strictEqual(promptKb.inline_keyboard.length, 1);
  assert.strictEqual(promptKb.inline_keyboard[0][0].text, 'បោះបង់');
  assert.strictEqual(promptKb.inline_keyboard[0][1].text, 'យល់ព្រម');

  let record: PayrollRecord = {
    payrollRecordId: '2026-12_EMP_DUAL',
    employeeId: 'EMP_DUAL',
    payrollMonth: '2026-12',
    employeeName: 'Sokha Keo',
    position: 'Coordinator',
    telegramChatId: '555666777',
    netSalary: 100,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2026-12-01',
    updatedDate: '2026-12-01',
  };

  let confirmSaves = 0;
  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const deletedMessages: Array<{ chatId: string; msgId: number }> = [];
  const editedMarkups: Array<{ chatId: string; msgId: number; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const claimed = new Set<string>();

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => ({
      displayName: 'HR Team',
      telegramUsername: '@pw_hr',
      isEnabled: true,
    }),
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      if (recordId !== record.payrollRecordId) return { status: 'not_found' };
      if (String(chatId) !== String(record.telegramChatId)) return { status: 'unauthorized' };
      if (record.confirmationStatus === 'confirmed') {
        return { status: 'already_confirmed', record };
      }
      confirmSaves += 1;
      record = {
        ...record,
        confirmationStatus: 'confirmed',
        confirmedAt: '2026-12-05T10:00:00.000Z',
      };
      return { status: 'confirmed', record };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 700 + sentMessages.length } };
    },
    deleteMessage: async (_t, chatId, msgId) => {
      deletedMessages.push({ chatId, msgId });
      return { ok: true };
    },
    editMessageReplyMarkup: async (_t, chatId, msgId, replyMarkup) => {
      editedMarkups.push({ chatId, msgId, replyMarkup });
      return { ok: true };
    },
  };

  // 1. Tap detail button -> displays 12-2026 (no month name) and Khmer Confirm button
  await processTelegramUpdate(
    {
      update_id: 920000001,
      callback_query: {
        id: 'cb_detail',
        from: { id: 555666777 },
        message: {
          message_id: 501,
          chat: { id: 555666777 },
          reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, null, false),
        },
        data: 'detail:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes('• ប្រាក់ខែ: 12-2026'));
  assert.ok(!sentMessages[0].text.includes('ខែប្រាក់ខែ:'));
  assert.ok(!sentMessages[0].text.includes('December 2026'));

  // 2. Tap confirm on main notification -> opens Khmer confirmation popup; status remains pending
  await processTelegramUpdate(
    {
      update_id: 920000002,
      callback_query: {
        id: 'cb_main_confirm',
        from: { id: 555666777 },
        message: {
          message_id: 501,
          chat: { id: 555666777 },
          reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, null, false),
        },
        data: 'confirm:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'pending');
  assert.strictEqual(confirmSaves, 0);
  assert.strictEqual(sentMessages.length, 2);
  assert.ok(sentMessages[1].text.includes('<b>សូមពិនិត្យ និងបញ្ជាក់ប្រាក់ខែអ្នក</b>'));
  assert.ok(sentMessages[1].text.includes('<b>ប្រាក់ខែ:</b> 12-2026'));
  assert.ok(!sentMessages[1].text.includes('ខែប្រាក់ខែ:'));
  assert.ok(sentMessages[1].text.includes('<b>ប្រាក់ខែសុទ្ធ:</b> $100.00'));
  assert.strictEqual(sentMessages[1].replyMarkup.inline_keyboard[0][0].text, 'បោះបង់');
  assert.strictEqual(sentMessages[1].replyMarkup.inline_keyboard[0][1].text, 'យល់ព្រម');

  // 3. Tap Cancel (បោះបង់) -> closes popup, status stays pending, 0 confirmation saves
  const cancelData = sentMessages[1].replyMarkup.inline_keyboard[0][0].callback_data;
  await processTelegramUpdate(
    {
      update_id: 920000003,
      callback_query: {
        id: 'cb_cancel_popup',
        from: { id: 555666777 },
        message: { message_id: 702, chat: { id: 555666777 } },
        data: cancelData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'pending');
  assert.strictEqual(confirmSaves, 0);
  assert.strictEqual(deletedMessages.length, 1);
  assert.strictEqual(deletedMessages[0].msgId, 702);

  // 4. Tap confirm from detail message -> opens same Khmer confirmation popup
  await processTelegramUpdate(
    {
      update_id: 920000004,
      callback_query: {
        id: 'cb_detail_confirm',
        from: { id: 555666777 },
        message: {
          message_id: 701,
          chat: { id: 555666777 },
          reply_markup: buildSalaryDetailInlineKeyboard(record.payrollRecordId, null, false),
        },
        data: 'confirm:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sentMessages.length, 3);
  assert.strictEqual(sentMessages[2].replyMarkup.inline_keyboard[0][0].text, 'បោះបង់');
  assert.strictEqual(sentMessages[2].replyMarkup.inline_keyboard[0][1].text, 'យល់ព្រម');

  // 5. Tap final Confirm (យល់ព្រម) -> saves confirmation once, closes popup, updates detail message keyboard
  const finalConfirmData = sentMessages[2].replyMarkup.inline_keyboard[0][1].callback_data;
  await processTelegramUpdate(
    {
      update_id: 920000005,
      callback_query: {
        id: 'cb_final_confirm',
        from: { id: 555666777 },
        message: { message_id: 703, chat: { id: 555666777 } },
        data: finalConfirmData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'confirmed');
  assert.strictEqual(confirmSaves, 1);
  assert.ok(record.confirmedAt);
  assert.strictEqual(deletedMessages.length, 2);
  // Step 1 removed inline keyboard from original Notification Summary (501); Step 5 updated Full Details (701)
  assert.strictEqual(editedMarkups.length, 2);
  assert.deepStrictEqual(editedMarkups[0], {
    chatId: '555666777',
    msgId: 501,
    replyMarkup: { inline_keyboard: [] },
  });
  assert.strictEqual(editedMarkups[1].msgId, 701);
  assert.strictEqual(editedMarkups[1].replyMarkup.inline_keyboard[0][0].text, '✅ បានយល់ព្រម');

  // 6. Repeat confirm attempt -> Khmer alert and no duplicate confirmation save
  await processTelegramUpdate(
    {
      update_id: 920000006,
      callback_query: {
        id: 'cb_repeat_confirm',
        from: { id: 555666777 },
        message: { message_id: 501, chat: { id: 555666777 } },
        data: 'confirm:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(confirmSaves, 1);
  const repeatAns = callbackAnswers.find((c) => c.id === 'cb_repeat_confirm');
  assert.strictEqual(repeatAns?.text, 'ប្រាក់ខែនេះត្រូវបានបញ្ជាក់រួចហើយ។');
});

test('Details callback removes all three original summary buttons strictly after Full Salary Details delivery', async () => {
  const hrContact: HrContactSettings = {
    displayName: 'HR Support',
    telegramUsername: '@pw_hr_support',
    isEnabled: true,
  };

  let record: PayrollRecord = {
    id: '2026-12_EMP_DET_BTN',
    payrollRecordId: '2026-12_EMP_DET_BTN',
    employeeId: 'EMP_DET_BTN',
    payrollMonth: '2026-12',
    employeeName: 'Vanna Sok',
    position: 'Finance',
    telegramChatId: '888777666',
    netSalary: 950,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 950,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    telegramMessageId: 4001,
    confirmationStatus: 'pending',
    createdDate: '2026-12-01',
    updatedDate: '2026-12-01',
  };

  const callOrder: string[] = [];
  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any; returnedMsgId: number }> = [];
  const editedMarkups: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const claimed = new Set<string>();
  let confirmCount = 0;

  let sendShouldFail = false;
  let editShouldFail = false;

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      confirmCount += 1;
      record = {
        ...record,
        confirmationStatus: 'confirmed',
        confirmedAt: '2026-12-06T00:00:00.000Z',
        confirmedByChatId: chatId,
      };
      return { status: 'confirmed', record };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callOrder.push(`answer:${id}`);
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      callOrder.push('sendMessage');
      if (sendShouldFail) {
        return { ok: false, error_code: 500, description: 'Simulated Telegram sendMessage failure' };
      }
      const msgId = 9000 + sentMessages.length + 1;
      sentMessages.push({ chatId, text, replyMarkup, returnedMsgId: msgId });
      return { ok: true, result: { message_id: msgId } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      callOrder.push(`editReplyMarkup:${messageId}`);
      editedMarkups.push({ chatId, messageId, replyMarkup });
      if (editShouldFail) {
        return { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' };
      }
      return { ok: true, result: { message_id: messageId } };
    },
    deleteMessage: async () => ({ ok: true }),
  };

  // Case 1: Full Details sending fails -> original three buttons MUST remain (editMessageReplyMarkup NOT called)
  sendShouldFail = true;
  const failRes = await processTelegramUpdate(
    {
      update_id: 930000001,
      callback_query: {
        id: 'cb_det_fail',
        from: { id: 888777666 },
        message: {
          message_id: 4001,
          chat: { id: 888777666 },
          reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false),
        },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(failRes, false);
  assert.strictEqual(editedMarkups.length, 0, 'Must keep original three buttons when Full Salary Details send fails');
  assert.strictEqual(claimed.has('930000001'), true, 'Failed update_id is atomically claimed pre-send so duplicate concurrent workers cannot double-send, while original buttons remain for a fresh manual retry click');
  assert.strictEqual(confirmCount, 0, 'Confirm must never execute automatically');

  // Case 2: Full Details succeeds -> sendMessage FIRST, then editMessageReplyMarkup on ORIGINAL msg 4001 (NOT detail msg 9001)
  sendShouldFail = false;
  callOrder.length = 0;
  const okRes = await processTelegramUpdate(
    {
      update_id: 930000002,
      callback_query: {
        id: 'cb_det_ok',
        from: { id: 888777666 },
        message: {
          message_id: 4001,
          chat: { id: 888777666 },
          reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false),
        },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(okRes, true);
  assert.strictEqual(sentMessages.length, 1);
  assert.strictEqual(sentMessages[0].returnedMsgId, 9001);
  assert.ok(sentMessages[0].text.includes('Prime Way – ព័ត៌មានលម្អិតប្រាក់ខែ'));
  assert.deepStrictEqual(callOrder, ['sendMessage', 'editReplyMarkup:4001', 'answer:cb_det_ok']);
  assert.strictEqual(editedMarkups.length, 1);
  assert.deepStrictEqual(editedMarkups[0], {
    chatId: '888777666',
    messageId: 4001,
    replyMarkup: { inline_keyboard: [] },
  });
  assert.notStrictEqual(editedMarkups[0].messageId, sentMessages[0].returnedMsgId);
  assert.strictEqual(confirmCount, 0, 'Confirm must not execute automatically');
  assert.strictEqual(record.confirmationStatus, 'pending');

  // Case 3: Repeat Details callback (duplicate update_id and new update_id) must NEVER create confirmation records
  const dupUpdateRes = await processTelegramUpdate(
    {
      update_id: 930000002,
      callback_query: {
        id: 'cb_det_dup_same_uid',
        from: { id: 888777666 },
        message: { message_id: 4001, chat: { id: 888777666 } },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(dupUpdateRes, false, 'Duplicate update_id must be deduplicated');
  assert.strictEqual(confirmCount, 0);

  // Case 4: Stale Confirm popup referencing original summary msg 4001 must NOT restore buttons onto msg 4001
  const staleConfirmRes = await processTelegramUpdate(
    {
      update_id: 930000003,
      callback_query: {
        id: 'cb_stale_confirm_from_summary',
        from: { id: 888777666 },
        message: { message_id: 9050, chat: { id: 888777666 } },
        data: `cf:1:4001:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(staleConfirmRes, true);
  assert.strictEqual(confirmCount, 1);
  assert.strictEqual(
    editedMarkups.length,
    1,
    'Final confirm from stale popup must NOT restore three buttons onto already-cleared Notification Summary msg 4001'
  );

  // Case 5: Details succeeds but editMessageReplyMarkup returns error -> handled explicitly without crashing or falsely throwing
  editShouldFail = true;
  const editFailRes = await processTelegramUpdate(
    {
      update_id: 930000004,
      callback_query: {
        id: 'cb_det_edit_fail',
        from: { id: 888777666 },
        message: { message_id: 4002, chat: { id: 888777666 } },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(editFailRes, true);
  assert.strictEqual(editedMarkups.length, 2);
  assert.strictEqual(editedMarkups[1].messageId, 4002);
  assert.strictEqual(callbackAnswers.some((a) => a.id === 'cb_det_edit_fail'), true);
});

test('Details callback idempotency (Tests A-E): atomic pre-send claim prevents duplicate Full Salary Details across retries, concurrent requests, and multi-instance races while allowing new manual clicks', async () => {
  const hrContact: HrContactSettings = {
    displayName: 'HR Support',
    telegramUsername: '@pw_hr_support',
    isEnabled: true,
  };

  const record: PayrollRecord = {
    id: '2026-12_EMP_IDEMP',
    payrollRecordId: '2026-12_EMP_IDEMP',
    employeeId: 'EMP_IDEMP',
    payrollMonth: '2026-12',
    employeeName: 'Bora Kim',
    position: 'Operations',
    telegramChatId: '777111222',
    netSalary: 820,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 820,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    telegramMessageId: 5001,
    confirmationStatus: 'pending',
    createdDate: '2026-12-01',
    updatedDate: '2026-12-01',
  };

  const claimed = new Set<string>();
  const events: string[] = [];
  const sentMessages: Array<{ chatId: string; text: string; msgId: number }> = [];
  const editedMarkups: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  let confirmCalls = 0;

  const makeDeps = (overrides?: Partial<TelegramUpdateDeps>): TelegramUpdateDeps => ({
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const key = String(id);
      events.push(`claim:${key}`);
      // Atomic create semantics matching Firestore currentDocument.exists=false
      if (claimed.has(key)) {
        return false;
      }
      claimed.add(key);
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async () => {
      confirmCalls += 1;
      return { status: 'not_found' };
    },
    answerCallback: async (_t, id) => {
      events.push(`answer:${id}`);
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text) => {
      events.push('sendMessage');
      await new Promise((r) => setTimeout(r, 15));
      const msgId = 8000 + sentMessages.length + 1;
      sentMessages.push({ chatId, text, msgId });
      return { ok: true, result: { message_id: msgId } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      events.push(`editReplyMarkup:${messageId}`);
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true, result: { message_id: messageId } };
    },
    ...overrides,
  });

  // Test A & E: Normal click -> atomic claim happens strictly BEFORE sendMessage, sends 1 Full Salary Details, removes all 3 buttons from msg 5001
  const normalUpdate = {
    update_id: 940000001,
    callback_query: {
      id: 'cb_test_a',
      from: { id: 777111222 },
      message: {
        message_id: 5001,
        chat: { id: 777111222 },
        reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false),
      },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const resA = await processTelegramUpdate(normalUpdate, 'dummy-token', makeDeps());
  assert.strictEqual(resA, true);
  assert.strictEqual(sentMessages.length, 1, 'Test A: Normal click must send exactly 1 Full Salary Details message');
  assert.deepStrictEqual(events, [
    'claim:940000001',
    'sendMessage',
    'editReplyMarkup:5001',
    'answer:cb_test_a',
  ]);
  assert.deepStrictEqual(editedMarkups[0], {
    chatId: '777111222',
    messageId: 5001,
    replyMarkup: { inline_keyboard: [] },
  });

  // Test B: Duplicate update (same update_id processed a second time) -> must NOT send another message
  const resB = await processTelegramUpdate(normalUpdate, 'dummy-token', makeDeps());
  assert.strictEqual(resB, false);
  assert.strictEqual(sentMessages.length, 1, 'Test B: Duplicate update_id must not send a second Details message');

  // Test C1: Concurrent processing on same process (two simultaneous webhooks with same update_id) -> exactly 1 send
  const concurrentUpdate = {
    update_id: 940000002,
    callback_query: {
      id: 'cb_test_c1',
      from: { id: 777111222 },
      message: {
        message_id: 5002,
        chat: { id: 777111222 },
        reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false),
      },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const [resC1a, resC1b] = await Promise.all([
    processTelegramUpdate(concurrentUpdate, 'dummy-token', makeDeps()),
    processTelegramUpdate(concurrentUpdate, 'dummy-token', makeDeps()),
  ]);
  assert.strictEqual([resC1a, resC1b].filter(Boolean).length, 1, 'Test C1: Exactly one concurrent request may succeed');
  assert.strictEqual(sentMessages.length, 2, 'Test C1: Concurrent duplicate update_id must produce strictly 1 Details send');
  assert.deepStrictEqual(editedMarkups[1], {
    chatId: '777111222',
    messageId: 5002,
    replyMarkup: { inline_keyboard: [] },
  });

  // Test C2: Cross-instance concurrent race (second backend server saw isUpdateProcessed=false before first wrote,
  // then lost Firestore's atomic currentDocument.exists=false claim) -> MUST abort BEFORE calling sendMessage!
  const crossInstanceUpdate = {
    update_id: 940000003,
    callback_query: {
      id: 'cb_test_c2_loser',
      from: { id: 777111222 },
      message: {
        message_id: 5003,
        chat: { id: 777111222 },
        reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false),
      },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const resC2Loser = await processTelegramUpdate(
    crossInstanceUpdate,
    'dummy-token',
    makeDeps({
      isUpdateProcessed: async () => false, // Simulate stale GET before winner wrote
      claimUpdateId: async () => false,     // Simulate Firestore HTTP 409 ALREADY_EXISTS
    })
  );
  assert.strictEqual(resC2Loser, false, 'Test C2: Losing server instance must abort when atomic Firestore claim fails');
  assert.strictEqual(sentMessages.length, 2, 'Test C2: Losing server instance must NOT send a duplicate Details message');

  // Test D & E: New manual click on a brand-new Notification Summary message (msg 5004, fresh update_id) -> sends 1 new Details + removes buttons
  const newManualUpdate = {
    update_id: 940000004,
    callback_query: {
      id: 'cb_test_d',
      from: { id: 777111222 },
      message: {
        message_id: 5004,
        chat: { id: 777111222 },
        reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false),
      },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const resD = await processTelegramUpdate(newManualUpdate, 'dummy-token', makeDeps());
  assert.strictEqual(resD, true, 'Test D: New valid manual Details click must not be blocked by earlier clicks');
  assert.strictEqual(sentMessages.length, 3, 'Test D: New valid manual click must send exactly 1 new Details message');
  assert.deepStrictEqual(editedMarkups[2], {
    chatId: '777111222',
    messageId: 5004,
    replyMarkup: { inline_keyboard: [] },
  });

  // Rapid double-tap with a DIFFERENT update_id on the exact same already-handled summary msg 5004 -> suppressed
  const rapidDoubleTap = {
    update_id: 940000005,
    callback_query: {
      id: 'cb_test_double_tap',
      from: { id: 777111222 },
      message: {
        message_id: 5004,
        chat: { id: 777111222 },
        reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false),
      },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const resDoubleTap = await processTelegramUpdate(rapidDoubleTap, 'dummy-token', makeDeps());
  assert.strictEqual(resDoubleTap, false, 'Rapid double-tap on an already-cleared summary message must not send a duplicate');
  assert.strictEqual(sentMessages.length, 3);
  assert.strictEqual(confirmCalls, 0, 'Details clicks must never create confirmation records');
});

test('Telegram /start Idempotency: Desktop/Mobile single send, atomic pre-send claim, cross-instance race, mobile double-burst, and delete-chat restart', async () => {
  const hrContact: HrContactSettings = {
    isEnabled: true,
    displayName: 'ទាក់ទង HR',
    telegramUsername: 'him_sreyneang',
  };
  const claimed = new Set<string>();
  const events: string[] = [];
  const sentWelcomes: Array<{ chatId: string; text: string; replyMarkup: any; parseMode: any }> = [];

  const makeDeps = (overrides?: Partial<TelegramUpdateDeps>): TelegramUpdateDeps => ({
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const key = String(id);
      events.push(`claim:${key}`);
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
    sendMessage: async (_token, chatId, text, replyMarkup, parseMode) => {
      events.push(`send:${chatId}`);
      await new Promise((r) => setTimeout(r, 25));
      sentWelcomes.push({ chatId, text, replyMarkup, parseMode });
      return { ok: true, result: { message_id: 9000 + sentWelcomes.length } };
    },
    ...overrides,
  });

  // 1. Single /start click (Desktop/Mobile) -> atomic claim happens strictly BEFORE sendMessage
  const singleStart = {
    update_id: 950000001,
    message: {
      message_id: 6101,
      chat: { id: 888111222, type: 'private' },
      text: '/start',
    },
  };
  const res1 = await processTelegramUpdate(singleStart, 'dummy-token', makeDeps());
  assert.strictEqual(res1, true);
  assert.strictEqual(sentWelcomes.length, 1, 'Single /start must send exactly ONE welcome message');
  assert.strictEqual(events[0], 'claim:950000001', 'Atomic update_id claim must run BEFORE sendMessage');
  assert.strictEqual(events[1], 'send:888111222');
  // Preserve exact Khmer welcome message & Copy ID + Contact HR buttons
  assert.strictEqual(sentWelcomes[0].text, buildWelcomeMessageHtml('888111222'));
  assert.strictEqual(sentWelcomes[0].parseMode, 'HTML');
  assert.deepStrictEqual(sentWelcomes[0].replyMarkup.inline_keyboard, [
    [{ text: '📋 Copy ID', copy_text: { text: '888111222' } }],
    [{ text: 'ទាក់ទង HR', url: 'https://t.me/him_sreyneang' }],
  ]);

  // 2. Duplicate webhook retry with identical update_id -> 0 extra messages
  const resDupRetry = await processTelegramUpdate(singleStart, 'dummy-token', makeDeps());
  assert.strictEqual(resDupRetry, false);
  assert.strictEqual(sentWelcomes.length, 1);

  // 3. Cross-instance race (e.g. Render + second instance both read isUpdateProcessed=false, loser fails atomic Firestore claim)
  const crossInstanceStart = {
    update_id: 950000002,
    message: {
      message_id: 6102,
      chat: { id: 888111222, type: 'private' },
      text: '/start@PW_Payroll_bot',
    },
  };
  const resCrossLoser = await processTelegramUpdate(
    crossInstanceStart,
    'dummy-token',
    makeDeps({
      isUpdateProcessed: async () => false, // Stale read before winning instance wrote
      claimUpdateId: async () => false,     // Firestore HTTP 409 ALREADY_EXISTS
    })
  );
  assert.strictEqual(resCrossLoser, false, 'Losing instance must abort when atomic claim fails');
  assert.strictEqual(sentWelcomes.length, 1, 'Losing instance must NEVER send a duplicate welcome message');

  // 4. Simultaneous mobile double-/start burst (two distinct update_ids arriving while first is in-flight for same chat)
  const mobileBurst1 = {
    update_id: 950000003,
    message: {
      message_id: 6103,
      chat: { id: 888111333, type: 'private' },
      text: '/start',
    },
  };
  const mobileBurst2 = {
    update_id: 950000004,
    message: {
      message_id: 6104,
      chat: { id: 888111333, type: 'private' },
      text: '/start',
    },
  };
  const [burstRes1, burstRes2] = await Promise.all([
    processTelegramUpdate(mobileBurst1, 'dummy-token', makeDeps()),
    processTelegramUpdate(mobileBurst2, 'dummy-token', makeDeps()),
  ]);
  assert.strictEqual(burstRes1, true);
  assert.strictEqual(burstRes2, false, 'Overlapping in-flight /start burst for same chat must be suppressed');
  assert.strictEqual(sentWelcomes.length, 2, 'Simultaneous mobile /start burst must send exactly ONE welcome message');

  // 5. Same (chatId, message_id) replayed under a different update_id -> suppressed
  const replayedMsgIdStart = {
    update_id: 950000005,
    message: {
      message_id: 6103,
      chat: { id: 888111333, type: 'private' },
      text: '/start',
    },
  };
  const resReplayedMsg = await processTelegramUpdate(replayedMsgIdStart, 'dummy-token', makeDeps());
  assert.strictEqual(resReplayedMsg, false, 'Replayed /start with same (chatId, message_id) must be suppressed');
  assert.strictEqual(sentWelcomes.length, 2);

  // 6. Delete chat history and restart later (sequential fresh update_id + fresh message_id) -> sends 1 fresh welcome
  const restartAfterDelete = {
    update_id: 950000006,
    message: {
      message_id: 6200,
      chat: { id: 888111333, type: 'private' },
      text: '/start',
    },
  };
  const resRestart = await processTelegramUpdate(restartAfterDelete, 'dummy-token', makeDeps());
  assert.strictEqual(resRestart, true, 'Restarting bot after deleting chat history must succeed cleanly');
  assert.strictEqual(sentWelcomes.length, 3, 'Restart after delete must send exactly 1 fresh welcome message');
  assert.strictEqual(sentWelcomes[2].chatId, '888111333');

  // 7. Single message containing two /start commands ("/start /start" or "/start\n/start") -> strictly 1 welcome message
  const doubleTextStart = {
    update_id: 950000007,
    message: {
      message_id: 6201,
      date: 1764301000,
      chat: { id: 888111444, type: 'private' },
      text: '/start /start',
    },
  };
  const resDoubleText = await processTelegramUpdate(doubleTextStart, 'dummy-token', makeDeps());
  assert.strictEqual(resDoubleText, true);
  assert.strictEqual(sentWelcomes.length, 4, 'Combined "/start /start" message must trigger strictly ONE welcome message');

  // 8. Two separate /start messages sent together on mobile within 2 seconds (sequential after first completes) -> strictly 1 welcome
  const mobileFirstMsg = {
    update_id: 950000008,
    message: {
      message_id: 6301,
      date: 1764302000,
      chat: { id: 888111555, type: 'private' },
      text: '/start',
    },
  };
  const mobileSecondMsgSameSecond = {
    update_id: 950000009,
    message: {
      message_id: 6302,
      date: 1764302001, // 1 second later (same single mobile Send action)
      chat: { id: 888111555, type: 'private' },
      text: '/start',
    },
  };
  const resMob1 = await processTelegramUpdate(mobileFirstMsg, 'dummy-token', makeDeps());
  const resMob2 = await processTelegramUpdate(mobileSecondMsgSameSecond, 'dummy-token', makeDeps());
  assert.strictEqual(resMob1, true);
  assert.strictEqual(resMob2, false, 'Back-to-back mobile /start within 2 seconds must be suppressed');
  assert.strictEqual(sentWelcomes.length, 5, 'Back-to-back mobile double /start must send strictly ONE welcome message');
  assert.strictEqual(claimed.has('950000009'), true, 'Suppressed burst update_id must be claimed so it never replays');

  // 9. Restarting after deleting chat history (>= 3s later) -> sends 1 fresh welcome message cleanly
  const mobileRestartLater = {
    update_id: 950000010,
    message: {
      message_id: 6303,
      date: 1764302010, // 10 seconds later
      chat: { id: 888111555, type: 'private' },
      text: '/start',
    },
  };
  const resMobLater = await processTelegramUpdate(mobileRestartLater, 'dummy-token', makeDeps());
  assert.strictEqual(resMobLater, true, 'Manual /start after deleting chat history must succeed cleanly');
  assert.strictEqual(sentWelcomes.length, 6);
});

test('syncTelegramBotCommands: cleans redundant scopes/languages and registers strictly ONE /start command in default scope', async () => {
  const apiCalls: Array<{ method: string; payload?: Record<string, unknown> }> = [];

  const result = await syncTelegramBotCommands('dummy-token', {
    callTelegramApi: async (method, payload) => {
      apiCalls.push({ method, payload });
      if (method === 'getMyCommands') {
        return { ok: true, result: [...CANONICAL_TELEGRAM_BOT_COMMANDS] };
      }
      if (method === 'getChatMenuButton') {
        return { ok: true, result: { type: 'default' } };
      }
      return { ok: true, result: true };
    },
  });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.commands.length, 1);
  assert.strictEqual(result.commands[0].command, 'start');
  assert.strictEqual(result.menuButtonType, 'default');

  const setCalls = apiCalls.filter((c) => c.method === 'setMyCommands');
  assert.strictEqual(setCalls.length, 1, 'setMyCommands must be called strictly ONCE');
  assert.deepStrictEqual(setCalls[0].payload, {
    commands: [{ command: 'start', description: 'Start / Get your Payroll Telegram ID' }],
    scope: { type: 'default' },
  });

  const deleteCalls = apiCalls.filter((c) => c.method === 'deleteMyCommands');
  assert.ok(
    deleteCalls.some((c) => (c.payload?.scope as any)?.type === 'all_private_chats' && !c.payload?.language_code),
    'Must clean redundant all_private_chats scope'
  );
  assert.ok(
    deleteCalls.some((c) => (c.payload?.scope as any)?.type === 'default' && c.payload?.language_code === 'en'),
    'Must clean redundant localized command overrides'
  );

  const menuCalls = apiCalls.filter((c) => c.method === 'setChatMenuButton');
  assert.strictEqual(menuCalls.length, 1);
  assert.deepStrictEqual(menuCalls[0].payload, { menu_button: { type: 'default' } });

  // Never calls setWebhook or deleteWebhook
  assert.strictEqual(
    apiCalls.some((c) => /webhook/i.test(c.method)),
    false,
    'Command sync must never touch Telegram webhook configuration'
  );
});








