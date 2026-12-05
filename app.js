"use strict";

const categories = {
  fuel: "Xăng / sạc điện",
  toll: "Phí đường bộ / cầu đường",
  parking: "Gửi xe",
  service: "Bảo dưỡng / sửa chữa",
  wash: "Rửa xe",
  insurance: "Bảo hiểm",
  inspection: "Đăng kiểm",
  accessories: "Đồ chơi / phụ kiện",
  purchase: "Mua xe",
  other: "Khác",
};

const storageKey = "so-xe.expenses.v1";
const sheetsTargetKey = "so-xe.google-sheet.v1";
const pickerDeveloperKey = document.querySelector('meta[name="google-picker-key"]')?.content;
const numberFormat = new Intl.NumberFormat("vi-VN");
const dateFormat = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short" });
const fullDateFormat = new Intl.DateTimeFormat("vi-VN", { day: "numeric", month: "numeric", year: "numeric" });
const money = value => numberFormat.format(value) + " ₫";
const get = id => document.getElementById(id);
const form = get("expense-form");
const expenseDialog = get("expense-dialog");
const backupDialog = get("backup-dialog");
const deleteDialog = get("delete-dialog");
const fields = form.elements;
const amountLimit = 1_000_000_000_000;
const odometerLimit = 100_000_000;
const periodLabels = { week: "tuần", month: "tháng", year: "năm", lifetime: "vòng đời" };
const categoryColors = {
  fuel: "#e7773c", toll: "#3b6eb7", parking: "#249682", service: "#9160bb",
  wash: "#2991bf", insurance: "#b88a2e", inspection: "#b65377", accessories: "#74892c",
  purchase: "#3848a4", other: "#718096",
};
const minimumDate = "1900-01-01";
const maximumDate = "9999-12-31";
const periodButtons = document.querySelectorAll("[data-period]");
let storageAvailable = true;
let expenses = [];
let activePeriod = "month";
let anchorDate = localDate();
let editingId;
let pendingNewId;
let sheetTarget;
let saving = false;
let connecting = false;

function localDate(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index ? 2 : 4, "0")).join("-");
}

function dateObject(date) {
  return new Date(date + "T12:00:00");
}

function validDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < minimumDate) return false;
  const parsed = dateObject(date);
  return Number.isFinite(parsed.getTime()) && localDate(parsed) === date;
}

function validNumber(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function validatedRecords(records) {
  if (!Array.isArray(records)) throw new Error("Invalid records");
  const ids = new Set();
  return records.map(record => {
    if (!record || typeof record !== "object") throw new Error("Invalid record");
    const { id, amount, category, date, odometer, note } = record;
    const knownCategory = Object.prototype.hasOwnProperty.call(categories, category);
    if (typeof id !== "string" || !id || id.length > 100 || ids.has(id)
      || !knownCategory || !validNumber(amount, 1, amountLimit) || !validDate(date)
      || (odometer !== null && !validNumber(odometer, 0, odometerLimit))
      || typeof note !== "string" || note.length > 200) throw new Error("Invalid record");
    ids.add(id);
    return { id, amount, category, date, odometer, note };
  });
}

function loadRecords() {
  const stored = localStorage.getItem(storageKey);
  return stored === null ? [] : validatedRecords(JSON.parse(stored));
}

function showStatus(id, message) {
  const target = get(id);
  target.textContent = message;
  target.hidden = !message;
}

function syncStorage() {
  if (sheetTarget) return;
  try {
    expenses = loadRecords();
    storageAvailable = true;
    showStatus("storage-error", "");
  } catch {
    storageAvailable = false;
    showStatus("storage-error", "Không đọc được dữ liệu trên trình duyệt này.");
  }
}

async function commit(change) {
  if (saving) throw new Error("Sổ Xe đang lưu một thay đổi. Hãy thử lại sau.");
  saving = true;
  try {
    if (sheetTarget) {
      const snapshot = await readSheetsStorage(sheetTarget);
      const current = snapshot.records;
      const updated = validatedRecords(change(current, snapshot.history));
      const currentById = new Map(current.map(record => [record.id, record]));
      const updatedIds = new Set(updated.map(record => record.id));
      const changes = updated.filter(record => JSON.stringify(record) !== JSON.stringify(currentById.get(record.id)))
        .map(record => ({ record, changeId: createId() }));
      for (const { id } of current) {
        if (!updatedIds.has(id)) changes.push({ removedId: id, changeId: createId() });
      }
      await appendSheetsChanges(sheetTarget, changes);
      expenses = updated;
      storageAvailable = true;
      showStatus("storage-error", "");
      return;
    }
    commitLocal(change);
  } finally {
    saving = false;
  }
}

function commitLocal(change) {
  const updated = change(loadRecords());
  localStorage.setItem(storageKey, JSON.stringify(updated));
  expenses = updated;
  storageAvailable = true;
  showStatus("storage-error", "");
}

function element(tag, className, content) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (content !== undefined) result.textContent = content;
  return result;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#" + name);
  svg.append(use);
  return svg;
}

function emptyState(target, symbol, title, message) {
  const box = element("div", "empty");
  box.append(icon(symbol), element("strong", "", title), element("p", "", message));
  target.replaceChildren(box);
}

function renderBreakdown(records, total) {
  const target = get("breakdown");
  if (!records.length) {
    emptyState(target, "chart", "Chưa có số liệu", "Chi phí theo nhóm sẽ hiển thị tại đây.");
    return;
  }
  const totals = new Map();
  for (const { category, amount } of records) {
    totals.set(category, (totals.get(category) ?? 0) + amount);
  }
  const ring = element("div", "donut");
  const center = element("div", "donut-inner");
  center.append(element("strong", "", totals.size), element("small", "", "nhóm chi"));
  ring.append(center);
  const segments = [];
  let offset = 0;
  const list = element("ul", "breakdown-list");
  for (const [category, amount] of [...totals].sort((a, b) => b[1] - a[1])) {
    const item = element("li");
    const line = element("div", "category-line");
    const swatch = element("span", "category-swatch");
    const color = categoryColors[category];
    swatch.style.backgroundColor = color;
    const share = amount / total * 100;
    const stop = segments.length === totals.size - 1 ? 100 : offset + share;
    segments.push(color + " " + offset + "% " + stop + "%");
    offset = stop;
    const value = element("span", "category-value");
    value.append(element("strong", "", money(amount)), element("small", "", numberFormat.format(Math.round(share)) + "%"));
    line.append(swatch, element("span", "", categories[category]), value);
    item.append(line);
    list.append(item);
  }
  ring.style.background = "conic-gradient(" + segments.join(",") + ")";
  target.replaceChildren(ring, list);
}

function shiftDate(date, days) {
  const shifted = new Date(date);
  shifted.setDate(shifted.getDate() + days);
  return shifted;
}

function periodStart(kind, date) {
  if (kind === "week") return shiftDate(date, -((date.getDay() + 6) % 7));
  if (kind === "month") return new Date(date.getFullYear(), date.getMonth(), 1, 12);
  return new Date(date.getFullYear(), 0, 1, 12);
}

function stepPeriod(kind, start, step) {
  if (kind === "week") return shiftDate(start, step * 7);
  if (kind === "month") return new Date(start.getFullYear(), start.getMonth() + step, 1, 12);
  return new Date(start.getFullYear() + step, 0, 1, 12);
}

function dateBounds(kind, start) {
  const end = stepPeriod(kind, start, 1);
  const last = shiftDate(end, -1);
  return { first: localDate(start), last: last.getFullYear() > 9999 ? maximumDate : localDate(last) };
}

function inBounds(record, bounds) {
  return !bounds || (record.date >= bounds.first && record.date <= bounds.last);
}

function totalOf(records) {
  return records.reduce((sum, record) => sum + record.amount, 0);
}

function shortDay(date) {
  return date.getDate() + "/" + (date.getMonth() + 1);
}

function reportLabel(kind, start, bounds, records) {
  if (kind === "week") {
    const last = dateObject(bounds.last);
    const firstLabel = start.getFullYear() === last.getFullYear() ? shortDay(start) : fullDateFormat.format(start);
    return firstLabel + " – " + fullDateFormat.format(last);
  }
  if (kind === "month") return "Tháng " + (start.getMonth() + 1) + "/" + start.getFullYear();
  if (kind === "year") return "Năm " + start.getFullYear();
  if (!records.length) return "Toàn bộ dữ liệu";
  const first = dateObject(records[records.length - 1].date);
  const last = dateObject(records[0].date);
  return records[0].date === records[records.length - 1].date
    ? fullDateFormat.format(first)
    : fullDateFormat.format(first) + " – " + fullDateFormat.format(last);
}

function makeBuckets(kind, start, records) {
  const bucket = (tick, label) => ({ tick, label, total: 0 });
  let buckets;
  let indexOf;
  if (kind === "week") {
    const ticks = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
    buckets = ticks.map((tick, index) => bucket(tick, "Ngày " + shortDay(shiftDate(start, index))));
    indexOf = date => (date.getDay() + 6) % 7;
  } else if (kind === "month") {
    const last = shiftDate(stepPeriod(kind, start, 1), -1).getDate();
    buckets = Array.from({ length: Math.ceil(last / 7) }, (_, index) => {
      const firstDay = index * 7 + 1;
      const lastDay = Math.min(firstDay + 6, last);
      const range = firstDay === lastDay ? String(firstDay) : firstDay + "–" + lastDay;
      return bucket(range, "Ngày " + range + "/" + (start.getMonth() + 1));
    });
    indexOf = date => Math.floor((date.getDate() - 1) / 7);
  } else if (kind === "year") {
    buckets = Array.from({ length: 12 }, (_, index) => bucket(String(index + 1), "Tháng " + (index + 1)));
    indexOf = date => date.getMonth();
  } else {
    const firstYear = dateObject(records[records.length - 1].date).getFullYear();
    const lastYear = dateObject(records[0].date).getFullYear();
    const years = lastYear - firstYear + 1;
    const step = Math.ceil(years / 12);
    buckets = Array.from({ length: Math.ceil(years / step) }, (_, index) => {
      const first = firstYear + index * step;
      const last = Math.min(first + step - 1, lastYear);
      return first === last ? bucket(String(first), "Năm " + first) : bucket(first + "–" + String(last).slice(-2), "Từ " + first + " đến " + last);
    });
    indexOf = date => Math.floor((date.getFullYear() - firstYear) / step);
  }
  for (const record of records) buckets[indexOf(dateObject(record.date))].total += record.amount;
  return buckets;
}

function renderTrend(kind, start, records) {
  const descriptions = { week: "Theo ngày trong tuần", month: "Theo nhóm 7 ngày trong tháng", year: "Theo tháng trong năm", lifetime: "Theo năm kể từ khoản chi đầu tiên" };
  get("trend-subtitle").textContent = descriptions[kind];
  const target = get("trend");
  if (!records.length) {
    emptyState(target, "chart", "Chưa có chi phí trong kỳ", "Biểu đồ sẽ hiển thị khi có khoản chi.");
    return;
  }
  const buckets = makeBuckets(kind, start, records);
  const peak = Math.max(...buckets.map(item => item.total));
  const readout = element("div", "chart-readout");
  readout.setAttribute("aria-live", "polite");
  const readoutLabel = element("span");
  const readoutValue = element("strong");
  readout.append(readoutLabel, readoutValue);
  const frame = element("div", "chart-scroll");
  const columns = element("div", "chart-columns");
  columns.style.setProperty("--buckets", buckets.length);
  columns.dataset.wide = String(kind === "lifetime" && buckets.length > 6);
  let selectedButton;
  const selectBucket = (button, item) => {
    selectedButton?.setAttribute("aria-pressed", "false");
    selectedButton = button;
    button.setAttribute("aria-pressed", "true");
    readoutLabel.textContent = item.label;
    readoutValue.textContent = money(item.total);
  };
  for (const item of buckets) {
    const button = element("button", "chart-column");
    button.type = "button";
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-label", item.label + ", " + money(item.total));
    const track = element("span", "chart-track");
    const fill = element("span", "chart-fill");
    fill.style.setProperty("--height", item.total / peak * 100 + "%");
    track.append(fill);
    button.append(track, element("span", "chart-tick", item.tick));
    button.addEventListener("click", () => selectBucket(button, item));
    if (!selectedButton && item.total === peak) selectBucket(button, item);
    columns.append(button);
  }
  frame.append(columns);
  target.replaceChildren(readout, frame);
}

function renderHistory(records) {
  const target = get("history");
  if (!records.length) {
    emptyState(target, "receipt", "Chưa có khoản chi", "Bấm Thêm khoản chi để bắt đầu ghi sổ.");
    return;
  }
  const list = element("ul", "entry-list");
  for (const record of records) {
    const item = element("li");
    const button = element("button", "entry");
    button.type = "button";
    button.title = "Sửa khoản chi";
    button.addEventListener("click", () => openExpense(record));
    const badge = element("span", "entry-icon");
    badge.append(icon("receipt"));
    const details = element("span", "entry-detail");
    let metadata = dateFormat.format(dateObject(record.date));
    if (record.odometer !== null) metadata += " · " + numberFormat.format(record.odometer) + " km";
    details.append(element("strong", "", categories[record.category]), element("small", "", metadata));
    if (record.note) details.append(element("small", "", record.note));
    button.append(badge, details, element("strong", "entry-amount", money(record.amount)));
    item.append(button);
    list.append(item);
  }
  target.replaceChildren(list);
}

function render() {
  const isLifetime = activePeriod === "lifetime";
  const label = periodLabels[activePeriod];
  const start = isLifetime ? null : periodStart(activePeriod, dateObject(anchorDate));
  const bounds = isLifetime ? null : dateBounds(activePeriod, start);
  const records = expenses.filter(record => inBounds(record, bounds)).reverse().sort((a, b) => b.date.localeCompare(a.date));
  for (const button of periodButtons) button.setAttribute("aria-pressed", String(button.dataset.period === activePeriod));
  get("period-label").textContent = reportLabel(activePeriod, start, bounds, records);
  const previous = get("previous");
  const next = get("next");
  previous.hidden = next.hidden = isLifetime;
  if (!isLifetime) {
    previous.disabled = bounds.first <= minimumDate;
    next.disabled = bounds.last >= maximumDate;
    previous.setAttribute("aria-label", label[0].toUpperCase() + label.slice(1) + " trước");
    next.setAttribute("aria-label", label[0].toUpperCase() + label.slice(1) + " sau");
  }
  get("today").hidden = isLifetime || inBounds({ date: localDate() }, bounds);
  get("summary-title").textContent = isLifetime ? "Tổng chi vòng đời xe" : "Tổng chi trong " + label;
  const total = totalOf(records);
  get("total").textContent = money(total);
  get("count").textContent = records.length + " khoản chi";
  const comparison = get("comparison");
  comparison.hidden = true;
  if (!isLifetime && expenses.length) {
    const prior = dateBounds(activePeriod, stepPeriod(activePeriod, start, -1));
    const priorTotal = totalOf(expenses.filter(record => inBounds(record, prior)));
    if (priorTotal || total) {
      const change = priorTotal ? (total - priorTotal) / priorTotal * 100 : null;
      comparison.dataset.direction = change > 0 ? "up" : change < 0 ? "down" : "";
      comparison.textContent = change === null ? "Kỳ trước · 0 ₫" : "So với kỳ trước · " + (change > 0 ? "+" : change < 0 ? "−" : "") + numberFormat.format(Math.round(Math.abs(change) * 10) / 10) + "%";
      comparison.hidden = false;
    }
  }
  renderTrend(activePeriod, start, records);
  renderBreakdown(records, total);
  renderHistory(records);
}

function shiftReport(amount) {
  const start = periodStart(activePeriod, dateObject(anchorDate));
  const moved = localDate(stepPeriod(activePeriod, start, amount));
  anchorDate = moved < minimumDate ? minimumDate : moved;
  render();
}

function openExpense(record) {
  if (saving || connecting) return;
  if (sheetTarget && !googleSessionActive()) {
    get("backup-button").click();
    return;
  }
  form.reset();
  editingId = record?.id;
  pendingNewId = editingId ?? createId();
  get("expense-title").textContent = record ? "Sửa khoản chi" : "Thêm khoản chi";
  get("delete-button").hidden = !record;
  showStatus("form-error", "");
  const today = localDate();
  const bounds = activePeriod === "lifetime" ? null : dateBounds(activePeriod, periodStart(activePeriod, dateObject(anchorDate)));
  const defaultDate = inBounds({ date: today }, bounds) ? today : bounds.first;
  fields.date.value = record?.date ?? (defaultDate < minimumDate ? minimumDate : defaultDate);
  if (record) {
    fields.amount.value = numberFormat.format(record.amount);
    fields.category.value = record.category;
    fields.odometer.value = record.odometer === null ? "" : numberFormat.format(record.odometer);
    fields.note.value = record.note;
  }
  expenseDialog.showModal();
}

function parseInteger(value) {
  const trimmed = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(trimmed)) return NaN;
  return Number(trimmed.replace(/\./g, ""));
}

fields.amount.addEventListener("input", event => {
  if (event.isComposing) return;
  const input = event.currentTarget;
  const { value, selectionStart, selectionEnd } = input;
  const pasted = event.inputType === "insertFromPaste" || event.inputType === "insertFromDrop";
  if (pasted ? !/^(?:\d+|\d{1,3}([., \u00a0\u202f])\d{3}(?:\1\d{3})*)$/.test(value.trim()) : !/^[\d.]*$/.test(value)) return;
  const digits = value.replace(/\D/g, "");
  const formatted = digits.replace(/\B(?=(?:\d{3})+(?!\d))/g, ".");
  if (value === formatted) return;
  input.value = formatted;
  if (selectionStart === null || selectionEnd === null) return;
  const movePastSeparator = event.inputType === "deleteContentForward";
  const position = offset => {
    const digitsBefore = value.slice(0, offset).replace(/\D/g, "").length;
    let index = 0;
    for (let count = 0; count < digitsBefore; index += 1) {
      if (formatted[index] !== ".") count += 1;
    }
    return movePastSeparator && formatted[index] === "." ? index + 1 : index;
  };
  input.setSelectionRange(position(selectionStart), position(selectionEnd));
});

function createId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), number => number.toString(16).padStart(8, "0")).join("");
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (saving) return;
  const amount = parseInteger(fields.amount.value);
  const odometer = fields.odometer.value.trim() ? parseInteger(fields.odometer.value) : null;
  const date = fields.date.value;
  if (!validNumber(amount, 1, amountLimit)) {
    showStatus("form-error", "Nhập số tiền từ 1 đến " + money(amountLimit) + ".");
    fields.amount.focus();
    return;
  }
  if (odometer !== null && !validNumber(odometer, 0, odometerLimit)) {
    showStatus("form-error", "Nhập số km nguyên từ 0 đến " + numberFormat.format(odometerLimit) + ".");
    fields.odometer.focus();
    return;
  }
  if (!validDate(date)) {
    showStatus("form-error", "Chọn ngày hợp lệ từ năm 1900.");
    fields.date.focus();
    return;
  }
  const record = { id: pendingNewId, category: fields.category.value, date, amount, odometer, note: fields.note.value.trim() };
  const saveButton = form.querySelector('[type="submit"]');
  saveButton.disabled = true;
  try {
    await commit((current, history) => {
      const present = current.some(item => item.id === record.id);
      if (!present && history?.has(record.id)) throw new Error("Khoản chi này đã được xóa. Hãy cập nhật dữ liệu.");
      return present
        ? current.map(item => item.id === record.id ? record : item)
        : [...current, record];
    });
  } catch (error) {
    showStatus("form-error", sheetTarget ? cloudError(error) : "Không lưu được khoản chi trên trình duyệt này. Hãy thử lại.");
    return;
  } finally {
    saveButton.disabled = false;
  }
  anchorDate = date;
  render();
  expenseDialog.close();
});

get("delete-button").addEventListener("click", () => deleteDialog.showModal());
get("confirm-delete").addEventListener("click", async () => {
  if (saving) return;
  const id = editingId;
  try {
    await commit(current => current.filter(item => item.id !== id));
  } catch (error) {
    deleteDialog.close();
    showStatus("form-error", sheetTarget ? cloudError(error) : "Không xóa được khoản chi. Hãy thử lại.");
    return;
  }
  deleteDialog.close();
  expenseDialog.close();
  render();
});

function cloudError(error) {
  return error instanceof TypeError || !error?.message
    ? "Không kết nối được với Google Sheets. Hãy kiểm tra Internet và thử lại."
    : error.message;
}

function updateStorageOptions() {
  get("storage-mode").textContent = sheetTarget
    ? (googleSessionActive() ? "Đang lưu vào Google Sheets." : "Đăng nhập Google để xem và ghi chi phí trong bảng tính.")
    : "Dữ liệu hiện được lưu trên trình duyệt này.";
  get("connect-sheets").hidden = !pickerDeveloperKey;
  get("connect-sheets").textContent = sheetTarget ? "Đăng nhập lại Google" : "Kết nối Google Sheets";
  get("refresh-sheets").hidden = !sheetTarget || !googleSessionActive();
  let hasLocalRecords = false;
  try { hasLocalRecords = loadRecords().length > 0; } catch { /* Cloud remains usable. */ }
  get("migrate-sheets").hidden = !sheetTarget || !googleSessionActive() || !hasLocalRecords;
}

get("backup-button").addEventListener("click", () => {
  updateStorageOptions();
  showStatus("backup-status", "");
  backupDialog.showModal();
  if (pickerDeveloperKey && !googleSessionActive()) {
    const connect = get("connect-sheets");
    connect.disabled = true;
    prepareGoogleSheets().catch(error => showStatus("backup-status", cloudError(error)))
      .finally(() => { connect.disabled = false; });
  }
});

get("connect-sheets").addEventListener("click", async () => {
  if (saving || connecting || !pickerDeveloperKey) return;
  connecting = true;
  const connect = get("connect-sheets");
  connect.disabled = true;
  try {
    const auth = authorizeGoogleSheets();
    backupDialog.close();
    await auth;
    let id = sheetTarget;
    let snapshot;
    if (id && await isDestinationSheet(id)) {
      try {
        snapshot = await readSheetsStorage(id);
      } catch (error) {
        if (!error.reselectSheet) throw error;
      }
    }
    if (!snapshot) {
      const selected = await pickGoogleSpreadsheet(pickerDeveloperKey);
      if (!selected) return;
      id = selected.id;
      if (!await isDestinationSheet(id)) throw new Error("Hãy chọn bảng Chi phí sử dụng car đã được chỉ định.");
      await openSheetsStorage(id);
      snapshot = await readSheetsStorage(id);
    }
    localStorage.setItem(sheetsTargetKey, id);
    sheetTarget = id;
    expenses = snapshot.records;
    storageAvailable = true;
    showStatus("storage-error", "");
    render();
    updateStorageOptions();
    showStatus("backup-status", "Đã kết nối với Google Sheets.");
    backupDialog.showModal();
  } catch (error) {
    if (!backupDialog.open) backupDialog.showModal();
    showStatus("backup-status", cloudError(error));
  } finally {
    connecting = false;
    connect.disabled = false;
  }
});

get("refresh-sheets").addEventListener("click", async () => {
  if (saving) return;
  try {
    await commit(current => current);
    render();
    showStatus("backup-status", "Đã cập nhật từ Google Sheets.");
  } catch (error) {
    updateStorageOptions();
    showStatus("backup-status", cloudError(error));
  }
});

get("migrate-sheets").addEventListener("click", async () => {
  if (saving) return;
  let migrated = 0;
  try {
    const records = loadRecords();
    await commit((current, history) => {
      const added = records.filter(record => !history.has(record.id));
      migrated = added.length;
      return [...current, ...added];
    });
    render();
    showStatus("backup-status", migrated ? "Đã chép " + migrated + " khoản chi lên Google Sheets." : "Không có khoản chi mới cần chép.");
  } catch (error) {
    showStatus("backup-status", cloudError(error));
  }
});

get("export").addEventListener("click", async () => {
  if (saving) return;
  try {
    if (sheetTarget) await commit(current => current);
    else syncStorage();
  } catch (error) {
    showStatus("backup-status", cloudError(error));
    return;
  }
  if (!storageAvailable) {
    showStatus("backup-status", "Không đọc được dữ liệu để sao lưu.");
    return;
  }
  const file = new Blob([JSON.stringify({ version: 1, expenses }, null, 2)], { type: "application/json" });
  const link = element("a");
  link.href = URL.createObjectURL(file);
  link.download = "so-xe-" + localDate() + ".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
});

const importFile = get("import-file");
get("import").addEventListener("click", () => importFile.click());
importFile.addEventListener("change", async () => {
  const file = importFile.files[0];
  importFile.value = "";
  if (!file) return;
  let records;
  try {
    const data = JSON.parse(await file.text());
    if (data?.version !== 1) throw new Error("Invalid backup");
    records = validatedRecords(data.expenses);
  } catch {
    showStatus("backup-status", "Tệp này không phải bản sao hợp lệ của Sổ Xe.");
    return;
  }
  let addedRecords;
  try {
    await commit((current, history) => {
      const knownIds = history ?? new Set(current.map(item => item.id));
      addedRecords = records.filter(item => !knownIds.has(item.id));
      return [...current, ...addedRecords];
    });
  } catch (error) {
    showStatus("backup-status", sheetTarget ? cloudError(error) : "Không lưu được dữ liệu nhập vào.");
    return;
  }
  if (addedRecords.length) {
    const bounds = activePeriod === "lifetime" ? null : dateBounds(activePeriod, periodStart(activePeriod, dateObject(anchorDate)));
    if (!addedRecords.some(item => inBounds(item, bounds))) {
      anchorDate = addedRecords.map(item => item.date).sort().at(-1);
    }
    showStatus("backup-status", "Đã nhập " + addedRecords.length + " khoản chi.");
  } else {
    showStatus("backup-status", "Tệp không có khoản chi mới.");
  }
  render();
});

for (const [value, label] of Object.entries(categories)) {
  fields.category.add(new Option(label, value));
}
for (const button of document.querySelectorAll("[data-add]")) {
  button.addEventListener("click", () => openExpense());
}
for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => get(button.dataset.close).close());
}
for (const button of periodButtons) {
  button.addEventListener("click", () => {
    activePeriod = button.dataset.period;
    render();
  });
}
get("previous").addEventListener("click", () => shiftReport(-1));
get("next").addEventListener("click", () => shiftReport(1));
get("today").addEventListener("click", () => {
  anchorDate = localDate();
  render();
});
window.addEventListener("storage", event => {
  if (!sheetTarget && (event.key === storageKey || event.key === null)) {
    syncStorage();
    render();
  }
});
try { if (pickerDeveloperKey) sheetTarget = localStorage.getItem(sheetsTargetKey); } catch { /* Use local mode. */ }
syncStorage();
render();
if (sheetTarget) showStatus("storage-error", "Mở mục Dữ liệu để đăng nhập Google và xem các khoản chi.");
