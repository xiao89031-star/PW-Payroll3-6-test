import { Employee, HrContactSettings, PayrollRecord } from '../types';
import {
  PAYROLL_KEYS,
  calculatePayrollBreakdown,
  parseNumericValue,
  resolveSalaryFieldValue,
} from './payrollCalculator';

/**
 * Escapes HTML special characters for Telegram HTML parse_mode.
 */
export function escapeTelegramHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Normalizes and validates a Telegram username (without leading @).
 * Returns empty string if missing or invalid so invalid t.me URLs are never generated.
 */
export function cleanTelegramUsername(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '')
    .replace(/^@+/, '')
    .split(/[/?#]/)[0]
    .trim();
  if (!cleaned || !/^[a-zA-Z0-9_]{3,64}$/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Builds the shared Telegram URL button from the single HR/Admin Contact Configuration.
 * Used as the single source of truth for both /start welcome and salary notifications.
 * Returns null if contact is disabled, label is empty, or username is missing/invalid.
 */
export function buildSharedContactButton(
  hrContact?: HrContactSettings | null
): { text: string; url: string } | null {
  if (!hrContact || !hrContact.isEnabled) {
    return null;
  }

  const label = (hrContact.displayName || '').trim();
  const cleanUsername = cleanTelegramUsername(hrContact.telegramUsername);

  if (!label || !cleanUsername) {
    return null;
  }

  return {
    text: label,
    url: `https://t.me/${cleanUsername}`,
  };
}

/**
 * Exact Telegram Bot /start Welcome Message Format in Khmer.
 * Preserves literal newline line breaks between the three lines and Khmer Unicode characters.
 */
export function buildWelcomeMessage(chatId: string): string {
  return `👉️️️️️️ សូមស្វាគមន៍មកកាន់ Prime Way

👉️️️️️️ លេខ ID: ${chatId}

👉️️️️️️ សូមផ្ញើ លេខ ID នេះទៅ HR`;
}

/**
 * HTML-formatted version of the exact 3-line Khmer welcome message.
 * Wraps the numeric Chat ID in <code>...</code> so employees can easily tap/select and copy it in Telegram,
 * while preserving the exact Khmer text and line breaks.
 */
export function buildWelcomeMessageHtml(chatId: string): string {
  const safeId = escapeTelegramHtml(String(chatId).trim());
  return `👉️️️️️️ សូមស្វាគមន៍មកកាន់ Prime Way

👉️️️️️️ លេខ ID: <code>${safeId}</code>

👉️️️️️️ សូមផ្ញើ លេខ ID នេះទៅ HR`;
}

/**
 * Builds the vertical 2-row inline keyboard under the /start welcome message:
 * Row 1: [📋 Copy ID] using Telegram Bot API CopyTextButton (copy_text) so tapping copies Chat ID directly to clipboard without sending extra messages.
 * Row 2: [<Shared Contact Display Name>] -> https://t.me/<username> (hidden if disabled or missing)
 */
export function buildWelcomeInlineKeyboard(
  chatId: string,
  hrContact?: HrContactSettings | null
): {
  inline_keyboard: Array<
    Array<{
      text: string;
      callback_data?: string;
      url?: string;
      copy_text?: { text: string };
    }>
  >;
} {
  const cleanId = String(chatId || '').trim();
  const rows: Array<
    Array<{
      text: string;
      callback_data?: string;
      url?: string;
      copy_text?: { text: string };
    }>
  > = [
    [
      cleanId
        ? { text: '📋 Copy ID', copy_text: { text: cleanId } }
        : { text: '📋 Copy ID', callback_data: 'copy_id:' },
    ],
  ];

  const contactBtn = buildSharedContactButton(hrContact);
  if (contactBtn) {
    rows.push([contactBtn]);
  }

  return { inline_keyboard: rows };
}

/**
 * Builds the 2-row Telegram inline keyboard for salary notifications:
 * Row 1: [ព័ត៌មានលម្អិត] [យល់ព្រម / ✅ បានយល់ព្រម]
 * Row 2: [ទាក់ទង HR] -> https://t.me/<username> (hidden if HR contact is disabled or missing)
 */
export function buildSalaryInlineKeyboard(
  recordId: string,
  hrContact?: HrContactSettings | null,
  isConfirmed: boolean = false
): { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> } {
  const firstRow = [
    { text: 'ព័ត៌មានលម្អិត', callback_data: `detail:${recordId}` },
    isConfirmed
      ? { text: '✅ បានយល់ព្រម', callback_data: `confirmed_done:${recordId}` }
      : { text: 'យល់ព្រម', callback_data: `confirm:${recordId}` },
  ];

  const rows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [firstRow];

  const contactBtn = buildSharedContactButton(hrContact);
  if (contactBtn) {
    rows.push([{ text: 'ទាក់ទង HR', url: contactBtn.url }]);
  }

  return { inline_keyboard: rows };
}

/**
 * Builds the inline keyboard for SALARY DETAILS STATEMENT messages:
 * Row 1: [យល់ព្រម / ✅ បានយល់ព្រម]
 * Row 2: [ទាក់ទង HR] -> https://t.me/<username> (hidden if HR contact is disabled or missing)
 */
export function buildSalaryDetailInlineKeyboard(
  recordId: string,
  hrContact?: HrContactSettings | null,
  isConfirmed: boolean = false
): { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> } {
  const firstRow = [
    isConfirmed
      ? { text: '✅ បានយល់ព្រម', callback_data: `confirmed_done:${recordId}` }
      : { text: 'យល់ព្រម', callback_data: `confirm:${recordId}` },
  ];

  const rows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [firstRow];

  const contactBtn = buildSharedContactButton(hrContact);
  if (contactBtn) {
    rows.push([{ text: 'ទាក់ទង HR', url: contactBtn.url }]);
  }

  return { inline_keyboard: rows };
}

function resolveSavedNetSalary(
  record: Pick<PayrollRecord, 'netSalary'> & {
    salaryFields?: PayrollRecord['salaryFields'];
    customAllowances?: PayrollRecord['customAllowances'];
    customDeductions?: PayrollRecord['customDeductions'];
    overtimeRecords?: PayrollRecord['overtimeRecords'];
  }
): number {
  const calc = calculatePayrollBreakdown(record.salaryFields, {
    customAllowances: record.customAllowances,
    customDeductions: record.customDeductions,
    overtimeRecords: record.overtimeRecords,
    fallbackNetSalary: record.netSalary,
  });
  if (calc.hasBreakdownInputs && !calc.calculationBlocked) {
    return calc.netSalary;
  }
  if (record.netSalary !== undefined && record.netSalary !== null && Number.isFinite(record.netSalary)) {
    return record.netSalary;
  }
  return parseNumericValue(resolveSalaryFieldValue(record.salaryFields, PAYROLL_KEYS.NET_SALARY)) ?? 0;
}

/**
 * Masks an ABA bank account number for Telegram privacy, exposing only the last 4 characters.
 * Example: "001233434" -> "******3434"
 */
export function maskAbaAccountNumber(rawAccount?: string | null): string | null {
  if (rawAccount === undefined || rawAccount === null) return null;
  const compact = String(rawAccount).trim().replace(/\s+/g, '');
  if (!compact) return null;
  if (compact.length < 4) {
    return '******';
  }
  return `******${compact.slice(-4)}`;
}

/**
 * Builds the Khmer salary confirmation popup text:
 * Title + Payroll Month (MM-YYYY) + Net Salary ($0.00) + Khmer confirmation instruction.
 */
export function buildCompactConfirmPromptText(
  record: Pick<PayrollRecord, 'payrollMonth' | 'netSalary'> & {
    payrollRecordId?: string;
    salaryFields?: PayrollRecord['salaryFields'];
    customAllowances?: PayrollRecord['customAllowances'];
    customDeductions?: PayrollRecord['customDeductions'];
    overtimeRecords?: PayrollRecord['overtimeRecords'];
  }
): string {
  const displayMonth = escapeTelegramHtml(
    formatTelegramPayrollMonth(
      record.payrollMonth || extractPayrollMonthFromRecordId(record.payrollRecordId)
    )
  );
  const netSalaryFormatted = formatUsdMoney(resolveSavedNetSalary(record));
  return [
    `<b>សូមពិនិត្យ និងបញ្ជាក់ប្រាក់ខែអ្នក</b>`,
    ``,
    `<b>ប្រាក់ខែ:</b> ${displayMonth}`,
    `<b>ប្រាក់ខែសុទ្ធ:</b> ${netSalaryFormatted}`,
    ``,
    `សូមចុច "យល់ព្រម" ប្រសិនបើត្រឹមត្រូវ`,
  ].join('\n');
}

export function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Builds the compact [បោះបង់] [យល់ព្រម] inline keyboard for the Khmer salary confirmation popup.
 * Cancel (បោះបង់) is always on the LEFT; Confirm (យល់ព្រម) is always on the RIGHT.
 * Encodes target original message ID and detail-button flag when within Telegram's 64-byte callback_data limit,
 * or accepts pre-generated fallback tokens when recordId is unusually long.
 */
export function buildCompactConfirmPromptKeyboard(
  recordId: string,
  origMsgId?: number,
  hasDetailBtn: boolean = true,
  fallbackTokens?: { confirmCallbackData?: string; cancelCallbackData?: string }
): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } {
  const detailFlag = hasDetailBtn ? '1' : '0';
  const safeMsgId = origMsgId && origMsgId > 0 ? Math.floor(origMsgId) : 0;
  const directConfirm = `cf:${detailFlag}:${safeMsgId}:${recordId}`;
  const directCancel = `cc:${recordId}`;

  const confirmData =
    getUtf8ByteLength(directConfirm) <= 64
      ? directConfirm
      : (fallbackTokens?.confirmCallbackData || directConfirm.slice(0, 64));

  const cancelData =
    getUtf8ByteLength(directCancel) <= 64
      ? directCancel
      : (fallbackTokens?.cancelCallbackData || directCancel.slice(0, 64));

  return {
    inline_keyboard: [
      [
        { text: 'បោះបង់', callback_data: cancelData },
        { text: 'យល់ព្រម', callback_data: confirmData },
      ],
    ],
  };
}

/**
 * Parses callback payload from either `cf:{0|1}:{origMsgId}:{recordId}` or legacy `confirm_final:{recordId}`.
 */
export function parseConfirmFinalPayload(payload: string): {
  recordId: string;
  origMsgId?: number;
  hasDetailBtn: boolean;
} {
  const match = /^([01]):(\d+):(.+)$/.exec(payload);
  if (match) {
    const hasDetailBtn = match[1] === '1';
    const parsedMsgId = Number(match[2]);
    return {
      recordId: match[3],
      origMsgId: parsedMsgId > 0 ? parsedMsgId : undefined,
      hasDetailBtn,
    };
  }
  return {
    recordId: payload,
    origMsgId: undefined,
    hasDetailBtn: true,
  };
}

/**
 * Redacts Telegram Bot Tokens and Bearer secrets before logging errors.
 */
export function sanitizeTelegramLog(input: unknown): string {
  const raw = input instanceof Error ? input.message : String(input || '');
  return raw
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]')
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
}

const MONTH_INDEX_BY_NAME: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

/**
 * Extracts a YYYY-MM or MM-YYYY prefix from a payrollRecordId (e.g. "2026-12_EMP001" -> "2026-12").
 */
export function extractPayrollMonthFromRecordId(recordId?: string | null): string | undefined {
  const raw = String(recordId || '').trim();
  if (!raw) return undefined;
  const isoPrefix = /^(\d{4}[-/]\d{1,2})(?:_|$)/.exec(raw);
  if (isoPrefix) return isoPrefix[1];
  const mmPrefix = /^(\d{1,2}[-/]\d{4})(?:_|$)/.exec(raw);
  if (mmPrefix) return mmPrefix[1];
  return undefined;
}

/**
 * Formats any payroll month value (e.g. "2026-12", "2027-1", "2026-12-01", "12-2026", "December 2026", "December, 2026")
 * into consistent MM-YYYY format for all Telegram salary messages (e.g. "12-2026", "01-2027").
 * Never outputs English month names.
 */
export function formatTelegramPayrollMonth(monthInput?: string | null): string {
  const raw = String(monthInput || '').trim();
  if (!raw) return 'N/A';

  // Match YYYY-MM, YYYY-M, YYYY/MM, YYYY_MM, or YYYY-MM-DD...
  const isoMatch = /^(\d{4})[-/_](\d{1,2})(?:[-/_]\d{1,2}(?:[T\s].*)?)?$/.exec(raw);
  if (isoMatch) {
    const year = isoMatch[1];
    const monthNum = parseInt(isoMatch[2], 10);
    if (monthNum >= 1 && monthNum <= 12) {
      return `${String(monthNum).padStart(2, '0')}-${year}`;
    }
  }

  // Match MM-YYYY, M-YYYY, MM/YYYY, M/YYYY, MM_YYYY
  const mmYyyyMatch = /^(\d{1,2})[-/_](\d{4})$/.exec(raw);
  if (mmYyyyMatch) {
    const monthNum = parseInt(mmYyyyMatch[1], 10);
    const year = mmYyyyMatch[2];
    if (monthNum >= 1 && monthNum <= 12) {
      return `${String(monthNum).padStart(2, '0')}-${year}`;
    }
  }

  // Match "Month YYYY", "Month, YYYY", "Month-YYYY", or embedded "... December 2026 ..."
  const nameFirstMatch = /\b([A-Za-z]+)[\s,/-]+(\d{4})\b/.exec(raw);
  if (nameFirstMatch) {
    const monthNum = MONTH_INDEX_BY_NAME[nameFirstMatch[1].toLowerCase()];
    if (monthNum) {
      return `${String(monthNum).padStart(2, '0')}-${nameFirstMatch[2]}`;
    }
  }

  // Match "YYYY Month", "YYYY-Month", or embedded "... 2026 December ..."
  const yearFirstMatch = /\b(\d{4})[\s,/-]+([A-Za-z]+)\b/.exec(raw);
  if (yearFirstMatch) {
    const monthNum = MONTH_INDEX_BY_NAME[yearFirstMatch[2].toLowerCase()];
    if (monthNum) {
      return `${String(monthNum).padStart(2, '0')}-${yearFirstMatch[1]}`;
    }
  }

  return raw;
}

/**
 * Formats a month identifier into MM-YYYY for Telegram display.
 */
export function formatPayrollMonthTitle(monthId: string, _explicitTitle?: string): string {
  return formatTelegramPayrollMonth(monthId);
}

function formatUsdMoney(amount: number): string {
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCountOrDays(val: unknown): string | null {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    const normalized = Math.round(val * 100) / 100;
    return Math.abs(normalized - Math.round(normalized)) < 1e-6
      ? String(Math.round(normalized))
      : String(normalized);
  }
  const trimmed = String(val).trim();
  if (trimmed === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      const normalized = Math.round(num * 100) / 100;
      return Math.abs(normalized - Math.round(normalized)) < 1e-6
        ? String(Math.round(normalized))
        : String(normalized);
    }
  }
  return trimmed;
}

function resolveOptionalText(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Formats the short, mobile-friendly Khmer-first main Telegram salary notification.
 * Uses the centralized payroll calculation result for Net Salary consistency.
 */
export function formatTelegramSalaryNotification(
  record: PayrollRecord,
  options?: {
    employee?: Partial<Employee> | null;
    monthTitle?: string;
  }
): string {
  const emp = options?.employee;
  const displayMonth = escapeTelegramHtml(
    formatTelegramPayrollMonth(
      record.payrollMonth || extractPayrollMonthFromRecordId(record.payrollRecordId) || options?.monthTitle
    )
  );
  const rawName = resolveOptionalText(record.employeeName || emp?.employeeName);
  const displayName = escapeTelegramHtml(rawName || 'បុគ្គលិក');
  const rawEmpId = resolveOptionalText(record.employeeId || emp?.employeeId);
  const rawPosition = resolveOptionalText(
    record.position || emp?.position || record.department || emp?.department
  );

  const savedNet = resolveSavedNetSalary(record);

  const infoLines: string[] = [
    `<b>ព័ត៌មានប្រាក់ខែ</b>`,
    `• ឈ្មោះ: ${displayName}`,
  ];
  if (rawEmpId) {
    infoLines.push(`• អត្តលេខ: <code>${escapeTelegramHtml(rawEmpId)}</code>`);
  }
  if (rawPosition && rawPosition.toUpperCase() !== 'N/A') {
    infoLines.push(`• តួនាទី: ${escapeTelegramHtml(rawPosition)}`);
  }
  if (displayMonth && displayMonth !== 'N/A') {
    infoLines.push(`• ប្រាក់ខែ: ${displayMonth}`);
  }

  return [
    `សួស្តី <b>${displayName}</b>!`,
    ``,
    `ប្រាក់ខែសម្រាប់ខែ <b>${displayMonth}</b> របស់អ្នករួចរាល់សម្រាប់ការពិនិត្យហើយ។`,
    ``,
    ...infoLines,
    ``,
    `💰 <b>ប្រាក់ខែសុទ្ធ (Net Salary): ${formatUsdMoney(savedNet)}</b>`,
    ``,
    `សូមពិនិត្យព័ត៌មានប្រាក់ខែរបស់អ្នក រួចចុច «យល់ព្រម» ប្រសិនបើត្រឹមត្រូវ`,
  ].join('\n');
}

/**
 * Formats clean, mobile-friendly Khmer-first Telegram Salary Details statement.
 * - Uses standard English colon ":" consistently (never Khmer colon "៖").
 * - Section A: Employee Info with masked ABA Account Number (last 4 digits only, e.g. ******3434).
 * - Section B: Earnings using centralized calculation results:
 *   - Basic Salary, Combined Attendance (Actual / Expected ថ្ងៃ), Earned Basic Salary (no daily wage)
 *   - Total Overtime only (hidden when 0; no individual items/hours/days/rates)
 *   - Total Allowances only (hidden when 0; no individual allowance items)
 *   - Total Income
 * - Section C: Deductions displaying all configured non-zero deduction items + Total Deductions (hidden when 0).
 * - Section D: Salary Summary (Total Income, Total Deductions, prominent Net Salary).
 */
export function formatTelegramSalaryDetails(
  record: PayrollRecord,
  _monthTitle?: string,
  options?: {
    employee?: Partial<Employee> | null;
  }
): string {
  const fields = record.salaryFields || {};
  const emp = options?.employee;
  const calc = calculatePayrollBreakdown(fields, {
    customAllowances: record.customAllowances,
    customDeductions: record.customDeductions,
    overtimeRecords: record.overtimeRecords,
    fallbackNetSalary: record.netSalary,
  });

  const displayMonth = formatTelegramPayrollMonth(
    record.payrollMonth || extractPayrollMonthFromRecordId(record.payrollRecordId) || _monthTitle
  );
  const rawName = resolveOptionalText(record.employeeName || emp?.employeeName);
  const displayName = escapeTelegramHtml(rawName || 'បុគ្គលិក');
  const rawEmpId = resolveOptionalText(record.employeeId || emp?.employeeId);
  const rawPosition = resolveOptionalText(
    record.position || emp?.position || record.department || emp?.department
  );

  const rawAbaAccount =
    resolveOptionalText(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ABA_ACCOUNT)) ||
    resolveOptionalText(emp?.abaAccount);
  const maskedAbaAccount = maskAbaAccountNumber(rawAbaAccount);
  const abaAccountName =
    resolveOptionalText(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ABA_NAME)) ||
    resolveOptionalText(emp?.abaAccountName);

  const employeeInfoLines: string[] = [
    `<b>A. ព័ត៌មានបុគ្គលិក</b>`,
    `• ឈ្មោះ: ${displayName}`,
  ];
  if (rawEmpId) {
    employeeInfoLines.push(`• អត្តលេខ: <code>${escapeTelegramHtml(rawEmpId)}</code>`);
  }
  if (rawPosition && rawPosition.toUpperCase() !== 'N/A') {
    employeeInfoLines.push(`• តួនាទី: ${escapeTelegramHtml(rawPosition)}`);
  }
  if (displayMonth && displayMonth !== 'N/A') {
    employeeInfoLines.push(`• ប្រាក់ខែ: ${escapeTelegramHtml(displayMonth)}`);
  }
  if (maskedAbaAccount) {
    employeeInfoLines.push(`• ABA Account: <code>${escapeTelegramHtml(maskedAbaAccount)}</code>`);
  }
  if (abaAccountName) {
    employeeInfoLines.push(`• ឈ្មោះគណនី ABA: ${escapeTelegramHtml(abaAccountName)}`);
  }

  const lines: string[] = [
    `<b>Prime Way – ព័ត៌មានលម្អិតប្រាក់ខែ</b>`,
    ``,
    ...employeeInfoLines,
  ];

  // B. ប្រាក់ចំណូល (Earnings)
  // Always display essential Basic Salary, Attendance, and Earned Basic Salary.
  // Hide Daily Wage, individual overtime items/hours/days/rates, individual allowance items, and zero optional items.
  const earningsLines: string[] = [];
  if (calc.basicSalary !== null) {
    earningsLines.push(`• ប្រាក់ខែគោល: ${formatUsdMoney(calc.basicSalary)}`);
  }

  const expectedDays = formatCountOrDays(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.EXPECTED_ATTENDANCE)
  );
  const actualDays = formatCountOrDays(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.ACTUAL_ATTENDANCE)
  );
  if (actualDays !== null && expectedDays !== null) {
    earningsLines.push(
      `• វត្តមាន: ${escapeTelegramHtml(actualDays)} / ${escapeTelegramHtml(expectedDays)} ថ្ងៃ`
    );
  } else if (actualDays !== null) {
    earningsLines.push(`• វត្តមាន: ${escapeTelegramHtml(actualDays)} ថ្ងៃ`);
  } else if (expectedDays !== null) {
    earningsLines.push(`• វត្តមាន: ${escapeTelegramHtml(expectedDays)} ថ្ងៃ`);
  }

  if (calc.earnedBasicSalary !== null) {
    earningsLines.push(`• ប្រាក់ខែទទួលបាន: ${formatUsdMoney(calc.earnedBasicSalary)}`);
  }

  // Overtime: total amount only (hide when 0; never show items, hours, days, or rates)
  if (calc.totalOvertime > 0) {
    earningsLines.push(`• ថែមម៉ោង: ${formatUsdMoney(calc.totalOvertime)}`);
  }

  // Allowances: total amount only (hide when 0; never show individual allowance items)
  const storedTotalAllowances = parseNumericValue(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.TOTAL_ALLOWANCES)
  );
  const resolvedTotalAllowances = calc.hasBreakdownInputs
    ? calc.totalAllowances
    : (storedTotalAllowances ?? calc.totalAllowances);

  if (resolvedTotalAllowances > 0) {
    earningsLines.push(`• ប្រាក់ឧបត្ថម្ភ: ${formatUsdMoney(resolvedTotalAllowances)}`);
  }

  const storedGross = parseNumericValue(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.GROSS_SALARY)
  );
  const resolvedTotalIncome = calc.hasBreakdownInputs
    ? calc.totalIncome
    : (storedGross ?? calc.totalIncome);

  if (earningsLines.length > 0 || calc.hasBreakdownInputs || storedGross !== null) {
    earningsLines.push(`<b>ប្រាក់ចំណូលសរុប: ${formatUsdMoney(resolvedTotalIncome)}</b>`);
    lines.push(``, `<b>B. ប្រាក់ចំណូល</b>`, ...earningsLines);
  }

  // C. ការកាត់ប្រាក់ (Deductions) — show all non-zero configured deduction items + Total Deductions; hide empty/zero
  const deductionLines: string[] = [];
  if (calc.reserveFundDeduction !== null && calc.reserveFundDeduction > 0) {
    deductionLines.push(`• ប្រាក់បម្រុង (Reserve Fund): ${formatUsdMoney(calc.reserveFundDeduction)}`);
  }
  if (calc.equipmentDeduction !== null && calc.equipmentDeduction > 0) {
    deductionLines.push(`• សម្ភារៈ (Equipment): ${formatUsdMoney(calc.equipmentDeduction)}`);
  }
  if (calc.attendanceDeduction !== null && calc.attendanceDeduction > 0) {
    deductionLines.push(`• កាត់វត្តមាន (Attendance): ${formatUsdMoney(calc.attendanceDeduction)}`);
  }
  if (calc.businessDeduction !== null && calc.businessDeduction > 0) {
    deductionLines.push(`• កាត់អាជីវកម្ម (Business): ${formatUsdMoney(calc.businessDeduction)}`);
  }
  if (calc.socialSecurityDeduction !== null && calc.socialSecurityDeduction > 0) {
    deductionLines.push(`• បសស (Social Security): ${formatUsdMoney(calc.socialSecurityDeduction)}`);
  }
  if (calc.advanceSalary !== null && calc.advanceSalary > 0) {
    deductionLines.push(`• ប្រាក់បើកមុន (Advance Salary): ${formatUsdMoney(calc.advanceSalary)}`);
  }
  if (calc.salaryTax !== null && calc.salaryTax > 0) {
    deductionLines.push(`• ពន្ធលើប្រាក់ខែ (Tax): ${formatUsdMoney(calc.salaryTax)}`);
  }
  for (const item of calc.customDeductions) {
    if (item.amount > 0) {
      deductionLines.push(`• ${escapeTelegramHtml(item.label)}: ${formatUsdMoney(item.amount)}`);
    }
  }

  const storedTotalDed = parseNumericValue(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.TOTAL_DEDUCTIONS)
  );
  const resolvedTotalDed = calc.hasBreakdownInputs
    ? calc.totalDeductions
    : (storedTotalDed ?? calc.totalDeductions);

  if (deductionLines.length > 0) {
    deductionLines.push(`<b>ការកាត់ប្រាក់សរុប: ${formatUsdMoney(resolvedTotalDed)}</b>`);
    lines.push(``, `<b>C. ការកាត់ប្រាក់</b>`, ...deductionLines);
  }

  // D. សរុបប្រាក់ខែ (Salary Summary)
  const authoritativeNet =
    calc.hasBreakdownInputs && !calc.calculationBlocked
      ? calc.netSalary
      : resolveSavedNetSalary(record);

  const summaryLines: string[] = [];
  if (calc.hasBreakdownInputs || storedGross !== null) {
    summaryLines.push(`• ប្រាក់ចំណូលសរុប: ${formatUsdMoney(resolvedTotalIncome)}`);
  }
  if (resolvedTotalDed > 0) {
    summaryLines.push(`• ការកាត់ប្រាក់សរុប: -${formatUsdMoney(resolvedTotalDed)}`);
  }
  summaryLines.push(`━━━━━━━━━━━━━━`);
  summaryLines.push(`💰 <b>ប្រាក់ខែសុទ្ធ (Net Salary): ${formatUsdMoney(authoritativeNet)}</b>`);

  lines.push(``, `<b>D. សរុបប្រាក់ខែ</b>`, ...summaryLines);
  lines.push(``, `សូមពិនិត្យព័ត៌មានប្រាក់ខែរបស់អ្នក រួចចុច «យល់ព្រម» ប្រសិនបើត្រឹមត្រូវ`);

  return lines.join('\n');
}
