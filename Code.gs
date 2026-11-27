function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Inspeksi Hydrant - HB 01')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getSheetHB01Data() {
  const pubUrl = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQ-ZYMPDEZZJyBgQuuxkCq1B5THtETjo8YVp58R0MzU84EhBhW2x8qC_RxeTNMrG5kw5kEn1o7tT8Yp/pubhtml";
  const baseUrl = pubUrl.replace(/\/pubhtml(\?.*)?$/i, '');

  const defaultParams = [
    "Kondisi Box",
    "Kondisi Nozzel",
    "Kondisi Hose",
    "Kondisi Pilar",
    "Kondisi Valve",
    "Kondisi Coupling",
    "Kondisi Water"
  ];

  try {
    const response = UrlFetchApp.fetch(pubUrl, { muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) {
      return {
        status: "error",
        message: "Gagal mengakses spreadsheet publik (HTTP " + response.getResponseCode() + ").",
        updatedAt: nowWib()
      };
    }

    const html = response.getContentText();
    const gid = findGidForSheet(html, "HB 01");

    let rows = [];
    let fetchMethod = "";

    // 1. Coba ambil CSV khusus sheet HB 01 jika gid ditemukan
    if (gid) {
      const csvUrl = baseUrl + "/pub?gid=" + encodeURIComponent(gid) + "&single=true&output=csv";
      const csvResp = UrlFetchApp.fetch(csvUrl, { muteHttpExceptions: true });
      if (csvResp.getResponseCode() === 200) {
        const csvText = csvResp.getContentText();
        if (csvText && !/^\s*<!DOCTYPE|^\s*<html/i.test(csvText)) {
          rows = Utilities.parseCsv(csvText).filter(function(r) {
            return r.some(function(c) { return String(c).trim() !== ""; });
          });
          if (rows.length > 0) {
            fetchMethod = "CSV (gid=" + gid + ")";
          }
        }
      }
    }

    // 2. Fallback: ambil HTML single sheet atau parse dari HTML utama
    if (rows.length === 0) {
      let targetHtml = html;
      if (gid) {
        const singleHtmlUrl = baseUrl + "/pubhtml?gid=" + encodeURIComponent(gid) + "&single=true";
        const singleResp = UrlFetchApp.fetch(singleHtmlUrl, { muteHttpExceptions: true });
        if (singleResp.getResponseCode() === 200) {
          targetHtml = singleResp.getContentText();
          fetchMethod = "HTML Single Sheet (gid=" + gid + ")";
        }
      } else {
        // Coba cari blok div yang memuat teks "HB 01" jika gid tidak terdeteksi
        const blockMatch = html.match(/<div[^>]*id=["']([^"']+)["'][^>]*>[\s\S]*?HB\s*01[\s\S]*?<\/div>/i);
        if (blockMatch) {
          targetHtml = blockMatch[0];
          fetchMethod = "HTML Block HB 01";
        } else {
          fetchMethod = "HTML Utama";
        }
      }

      rows = extractTableRowsFromHtml(targetHtml);
    }

    if (!rows || rows.length === 0) {
      return {
        status: "error",
        message: "Data pada sheet HB 01 kosong atau belum terpublikasi dengan benar.",
        updatedAt: nowWib()
      };
    }

    const record = buildRecordFromRows(rows, defaultParams, fetchMethod);

    return {
      status: "success",
      record: record,
      rawRows: rows,
      updatedAt: nowWib()
    };

  } catch (err) {
    return {
      status: "error",
      message: "Kesalahan saat sinkronisasi: " + err.message,
      updatedAt: nowWib()
    };
  }
}

function findGidForSheet(html, sheetName) {
  const escaped = sheetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');

  const patterns = [
    new RegExp('gid[=:"\']+([0-9]+)[^<]{0,400}>\\s*' + escaped + '\\s*<', 'i'),
    new RegExp('>\\s*' + escaped + '\\s*<[\\s\\S]{0,400}?gid[=:"\']+([0-9]+)', 'i'),
    new RegExp('name["\']?\\s*:\\s*["\']' + escaped + '["\'][\\s\\S]{0,300}?gid["\']?\\s*:\\s*["\']?([0-9]+)', 'i'),
    new RegExp('gid["\']?\\s*:\\s*["\']?([0-9]+)[\\s\\S]{0,300}?name["\']?\\s*:\\s*["\']' + escaped + '["\']', 'i')
  ];

  for (let i = 0; i < patterns.length; i++) {
    const match = html.match(patterns[i]);
    if (match && match[1]) {
      return match[1];
    }
  }
  return null;
}

function extractTableRowsFromHtml(htmlContent) {
  const tableMatch = htmlContent.match(/<table[^>]*class=["'][^"']*waffle[^"']*["'][^>]*>([\s\S]*?)<\/table>/i) ||
                     htmlContent.match(/<table[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return [];

  const result = [];
  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;

  while ((trMatch = trRegex.exec(tableMatch[0])) !== null) {
    const cells = [];
    const tdRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let tdMatch;

    while ((tdMatch = tdRegex.exec(trMatch[1])) !== null) {
      const cleaned = tdMatch[1]
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/\s+/g, ' ')
        .trim();
      cells.push(cleaned);
    }

    if (cells.some(function(c) { return c !== ""; })) {
      result.push(cells);
    }
  }

  return result;
}

function normalizeKey(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function buildRecordFromRows(rows, defaultParams, fetchMethod) {
  let code = "HB 01";
  let bulanPengecekan = "-";
  let status = "-";
  let tanggalPengecekan = "-";

  const foundParams = {};
  const extraParams = [];

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];

    // Deteksi kode unit jika ada di baris atas (misal HB 01 / HB-01)
    for (let c = 0; c < row.length; c++) {
      const cell = String(row[c] || "").trim();
      if (/^HB[\s_-]*0?1$/i.test(cell)) {
        code = cell.toUpperCase().replace(/[\s_-]+/, " ");
      }
    }

    // Pasangkan label di kolom c dengan nilai di kolom berikutnya yang tidak kosong
    for (let c = 0; c < row.length; c++) {
      const rawLabel = String(row[c] || "").trim();
      if (!rawLabel) continue;

      let val = "";
      for (let next = c + 1; next < row.length; next++) {
        const candidate = String(row[next] || "").trim();
        if (candidate !== "") {
          val = candidate;
          break;
        }
      }
      if (!val) continue;

      const normLabel = normalizeKey(rawLabel);

      if (normLabel.includes("bulan") && normLabel.includes("pengecekan")) {
        bulanPengecekan = val;
      } else if (normLabel === "status") {
        status = val;
      } else if (normLabel.includes("tanggal") && normLabel.includes("pengecekan")) {
        tanggalPengecekan = val;
      } else if (normLabel.startsWith("kondisi ")) {
        // Normalisasi ejaan umum seperti nozzel/nozzle
        const canonicalKey = normLabel.replace(/\bnozzle\b/g, "nozzel");
        foundParams[canonicalKey] = {
          label: rawLabel,
          value: val
        };
      }
    }
  }

  const parameters = [];
  const usedKeys = {};

  defaultParams.forEach(function(defLabel) {
    const normDef = normalizeKey(defLabel).replace(/\bnozzle\b/g, "nozzel");
    if (foundParams[normDef]) {
      parameters.push({
        label: foundParams[normDef].label,
        value: foundParams[normDef].value
      });
      usedKeys[normDef] = true;
    } else {
      parameters.push({
        label: defLabel,
        value: "-"
      });
    }
  });

  Object.keys(foundParams).forEach(function(k) {
    if (!usedKeys[k]) {
      extraParams.push({
        label: foundParams[k].label,
        value: foundParams[k].value
      });
    }
  });

  return {
    code: code,
    bulanPengecekan: bulanPengecekan,
    status: status,
    tanggalPengecekan: tanggalPengecekan,
    parameters: parameters.concat(extraParams),
    fetchMethod: fetchMethod,
    totalRows: rows.length
  };
}

function nowWib() {
  return new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" });
}
