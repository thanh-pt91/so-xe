"use strict";

const googleDriveScope = "https://www.googleapis.com/auth/drive.file";
const googleCloudProject = "22376402548";
const googleClientId = "22376402548-rarce0447gfqnia3g473jp72l1c353hj.apps.googleusercontent.com";
const sheetName = "Dữ liệu Sổ Xe";
const sheetColumns = ["Mã khoản chi", "Ngày", "Số tiền (₫)", "Nhóm", "Số km", "Ghi chú", "Thao tác", "Mã thay đổi"];
const sheetRange = encodeURIComponent("'" + sheetName + "'!A:H");
const sheetMimeType = "application/vnd.google-apps.spreadsheet";
const destinationHash = "5971ac79c1ddf062fae82c0f4d03c32c09b64af84d40d3dfd385bc5db7bf3dc2";
let googleLibraries;
let googleToken;
let googleTokenExpiry = 0;

function loadGoogleScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(new Error("Không tải được dịch vụ đăng nhập Google."));
    };
    document.head.append(script);
  });
}

function prepareGoogleSheets() {
  googleLibraries ??= Promise.all([
    window.google?.accounts?.oauth2 ? undefined : loadGoogleScript("https://accounts.google.com/gsi/client"),
    window.gapi ? undefined : loadGoogleScript("https://apis.google.com/js/api.js"),
  ]).then(() => new Promise((resolve, reject) => {
    gapi.load("picker", {
      callback: resolve, onerror: reject, ontimeout: reject, timeout: 12000,
    });
  })).catch(() => {
    googleLibraries = null;
    throw new Error("Không tải được dịch vụ Google. Hãy thử lại.");
  });
  return googleLibraries;
}

function authorizeGoogleSheets() {
  if (googleToken && Date.now() < googleTokenExpiry) return Promise.resolve();
  if (!window.google?.accounts?.oauth2 || !window.google?.picker) {
    return Promise.reject(new Error("Dịch vụ Google chưa sẵn sàng. Hãy mở lại mục Dữ liệu và thử lại."));
  }
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: googleClientId,
      scope: googleDriveScope,
      include_granted_scopes: false,
      callback: response => {
        if (!response.access_token || !google.accounts.oauth2.hasGrantedAllScopes(response, googleDriveScope)) {
          reject(new Error("Google chưa cấp quyền truy cập tệp đã chọn."));
          return;
        }
        googleToken = response.access_token;
        googleTokenExpiry = Date.now() + Math.max(0, Number(response.expires_in) - 30) * 1000;
        resolve();
      },
      error_callback: () => reject(new Error("Không mở được cửa sổ đăng nhập Google hoặc cửa sổ đã đóng.")),
    });
    client.requestAccessToken({ prompt: "" });
  });
}

function pickGoogleSpreadsheet(developerKey) {
  return new Promise((resolve, reject) => {
    const picker = google.picker;
    const view = new picker.DocsView(picker.ViewId.SPREADSHEETS);
    const dialog = new picker.PickerBuilder()
      .setAppId(googleCloudProject)
      .setDeveloperKey(developerKey)
      .setOAuthToken(googleToken)
      .setOrigin(location.origin)
      .setSelectableMimeTypes(sheetMimeType)
      .setLocale("vi")
      .setTitle("Chọn bảng tính Chi phí sử dụng car")
      .addView(view)
      .setCallback(data => {
        if (data.action === picker.Action.PICKED) resolve(data.docs[0]);
        if (data.action === picker.Action.CANCEL) resolve(null);
        if (data.action === "error") reject(new Error("Không mở được bộ chọn bảng tính Google."));
      }).build();
    dialog.setVisible(true);
  });
}

async function isDestinationSheet(id) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") === destinationHash;
}

function googleSessionActive() {
  return Boolean(googleToken && Date.now() < googleTokenExpiry);
}

async function sheetsRequest(id, suffix, init = {}) {
  if (!googleToken || Date.now() >= googleTokenExpiry) {
    throw new Error("Phiên Google đã hết hạn. Hãy chọn Kết nối Google Sheets để đăng nhập lại.");
  }
  if (!/^[\w-]{12,150}$/.test(id)) throw new Error("Mã bảng tính Google không hợp lệ.");
  const response = await fetch("https://sheets.googleapis.com/v4/spreadsheets/" + id + suffix, {
    method: init.method ?? "GET",
    cache: "no-store",
    headers: { Authorization: "Bearer " + googleToken, "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (response.status === 401) {
    googleToken = null;
    throw new Error("Phiên Google đã hết hạn. Hãy kết nối lại.");
  }
  if (response.status === 403 || response.status === 404) {
    const error = new Error("Không truy cập được bảng tính. Hãy kiểm tra quyền chỉnh sửa trong Google Sheets.");
    error.reselectSheet = true;
    throw error;
  }
  if (!response.ok) throw new Error("Google Sheets chưa xử lý được yêu cầu. Hãy thử lại.");
  return response.json();
}

async function openSheetsStorage(id) {
  const metadata = await sheetsRequest(id, "?fields=properties(title),sheets(properties(sheetId,title))");
  if (!metadata.sheets.some(sheet => sheet.properties.title === sheetName)) {
    const sheetId = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff;
    try {
      await sheetsRequest(id, ":batchUpdate", {
        method: "POST",
        body: { requests: [
          { addSheet: { properties: { sheetId, title: sheetName, gridProperties: { frozenRowCount: 1 } } } },
          { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, fields: "userEnteredValue",
            rows: [{ values: sheetColumns.map(stringValue => ({ userEnteredValue: { stringValue } })) }] } },
        ] },
      });
    } catch (error) {
      // Another browser may have created the tab while this request was in flight.
      const fresh = await sheetsRequest(id, "?fields=sheets(properties(title))");
      if (!fresh.sheets.some(sheet => sheet.properties.title === sheetName)) throw error;
    }
  }
  return metadata.properties.title;
}

async function readSheetsStorage(id) {
  const result = await sheetsRequest(id, "/values/" + sheetRange + "?valueRenderOption=UNFORMATTED_VALUE");
  const [header, ...rows] = result.values ?? [];
  if (!header || !sheetColumns.every((name, index) => header[index] === name)) {
    throw new Error("Tiêu đề cột trong trang Dữ liệu Sổ Xe đã thay đổi.");
  }
  const byId = new Map();
  const history = new Set();
  const changeIds = new Set();
  for (const [entryId, date, amount, category, km, note, action, changeId] of rows) {
    if (!changeId || changeIds.has(changeId)) continue;
    changeIds.add(changeId);
    history.add(entryId);
    if (action === "Xóa") {
      byId.delete(entryId);
    } else if (action === "Lưu") {
      byId.set(entryId, { id: entryId, date, amount, category, odometer: km === "" ? null : km, note: note ?? "" });
    }
  }
  return { records: validatedRecords([...byId.values()]), history, changeIds };
}

async function appendSheetsChanges(id, changes) {
  if (!changes.length) return;
  const values = changes.map(({ record, removedId, changeId }) =>
    record ? [record.id, record.date, record.amount, record.category, record.odometer ?? "", record.note, "Lưu", changeId]
      : [removedId, "", "", "", "", "", "Xóa", changeId]);
  try {
    await sheetsRequest(id, "/values/" + sheetRange + ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS", {
      method: "POST",
      body: { values },
    });
  } catch (error) {
    // Don't replay an ambiguous write. Check whether its unique change IDs reached the sheet.
    const latest = await readSheetsStorage(id).catch(() => null);
    if (!latest || !changes.every(change => latest.changeIds.has(change.changeId))) throw error;
  }
}
