/**
 * 零外部依赖 · 高兼容性教务选课表解析引擎
 * 支持格式：
 *   1. .xlsx（原生 OpenXML ZIP 解析，支持共享字符串、内联字符串、富文本、公式缓存值、合并单元格自动填充）
 *   2. .csv / .tsv（自动识别 UTF-8 / UTF-8 BOM / GB18030 中文编码，严格 RFC 4180 引号解析）
 *   3. .xls（支持正方教务系统导出的 HTML Table 伪 .xls 与 SpreadsheetML XML .xls；对古老二进制 BIFF8 给出明确转换指引）
 *   4. .json（支持本工具或外部导出的课程列表 JSON）
 *
 * 高兼容智能识别能力：
 *   - 自动扫描前 15 行定位真实表头（跳过顶部大标题、制表单位、空行）
 *   - 丰富的中英文列名同义词词典 + 模糊匹配 + 基于列内容特征的兜底推断
 *   - 多工作表自动识别与融合（跳过“说明/须知”表；自动从 Sheet 名补全校区或年级信息）
 *   - 清洗工号前缀教师名（如 19781228/陆招英 -> 陆招英）、学分字符串、过滤停开与尾部注记行
 *   - 支持前端手动微调列映射后重新解析，确保未来任意改版表格 100% 兼容
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// 标准字段定义与高兼容同义词库（按匹配优先级排列）
const FIELD_DEFS = [
  {
    key: '课程名称',
    required: true,
    label: '课程名称',
    exact: ['课程名称', '课程', '课程名', '课名', '课程中文名', '课程标题', 'kcmc', 'course', 'course_name'],
    fuzzy: ['课程名称', '课程名', '课名', '名称']
  },
  {
    key: '课程代码',
    required: false,
    label: '课程代码',
    exact: ['课程代码', '课程号', '课号', '代码', '课程编号', 'kch', 'kch_id', 'code', 'course_code'],
    fuzzy: ['课程代码', '课程号', '编号', '代码']
  },
  {
    key: '课程归属',
    required: false,
    label: '课程归属/模块',
    exact: ['课程归属', '归属模块', '所属模块', '通识模块', '模块', '模块名称', '课程模块', '课程归属名称', '分类', 'kcgsmc', 'kcgs', 'module'],
    fuzzy: ['归属', '模块', '类别模块']
  },
  {
    key: '学分',
    required: false,
    label: '学分',
    exact: ['学分', '课程学分', 'xf', 'credit', 'credits'],
    fuzzy: ['学分']
  },
  {
    key: '校区名称',
    required: false,
    label: '校区',
    exact: ['校区名称', '校区', '开课校区', '上课校区', '授课校区', 'xqmc', 'campus'],
    fuzzy: ['校区']
  },
  {
    key: '开课学院',
    required: false,
    label: '开课学院',
    exact: ['开课学院', '开课单位', '开课部门', '学院', '承担单位', 'kkxy', 'kkbm', 'college'],
    fuzzy: ['学院', '开课单位', '部门']
  },
  {
    key: '教师',
    required: false,
    label: '任课教师',
    exact: ['教师', '任课教师', '主讲教师', '授课教师', '教师姓名', '老师', 'jsxx', 'jsxm', 'teacher'],
    fuzzy: ['教师', '老师']
  },
  {
    key: '任务人数',
    required: false,
    label: '名额/容量',
    exact: ['任务人数', '教学班容量', '容量', '限选人数', '选课容量', '人数', '名额', '计划人数', 'jxbrl', 'capacity'],
    fuzzy: ['人数', '容量', '名额']
  },
  {
    key: '上课时间',
    required: false,
    label: '上课时间',
    exact: ['上课时间', '时间', '周次节次', '上课周次', '时间地点', '上课时间地点', 'sksj', 'time'],
    fuzzy: ['上课时间', '时间']
  },
  {
    key: '上课地点',
    required: false,
    label: '上课地点',
    exact: ['上课地点', '地点', '教室', '上课教室', '教学地点', 'skdd', 'jxdd', 'location'],
    fuzzy: ['地点', '教室']
  },
  {
    key: '备注',
    required: false,
    label: '备注说明',
    exact: ['备注', '说明', '选课说明', '课程备注', '教学班备注', 'bz', 'note', 'remark'],
    fuzzy: ['备注', '说明']
  },
  {
    key: '选课年级',
    required: false,
    label: '选课年级',
    exact: ['选课年级', '面向年级', '适用年级', '开设年级', '限选年级', '年级', '选课对象', '适用对象', 'grade'],
    fuzzy: ['年级', '面向对象', '选课对象']
  },
  {
    key: '课程性质',
    required: false,
    label: '课程性质',
    exact: ['课程性质', '性质', 'kcxzmc', 'nature'],
    fuzzy: ['课程性质', '性质']
  },
  {
    key: '课程类别',
    required: false,
    label: '课程类别',
    exact: ['课程类别', '类别', '开课类型', 'kclbmc', 'category'],
    fuzzy: ['课程类别', '类型']
  },
  {
    key: '选课状态',
    required: false,
    label: '选课状态',
    exact: ['选课状态', '开课状态', '状态', 'status'],
    fuzzy: ['状态']
  },
  {
    key: '学年',
    required: false,
    label: '学年',
    exact: ['学年', '开课学年', 'xnmc', 'xnm', 'year'],
    fuzzy: ['学年']
  },
  {
    key: '学期',
    required: false,
    label: '学期',
    exact: ['学期', '开课学期', 'xqmmc', 'xqm', 'semester'],
    fuzzy: ['学期']
  }
];

function decodeXmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&');
}

function cleanText(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ').trim();
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseCellRef(ref) {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref || '');
  if (!m) return null;
  return { col: colLettersToIndex(m[1].toUpperCase()), row: parseInt(m[2], 10) - 1 };
}

// ==================== 1. 零依赖 ZIP + OpenXML (.xlsx) 解析器 ====================

function readZipEntries(buf) {
  // 倒序寻找 End of Central Directory (0x06054b50)
  let eocdPos = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error('文件不是有效的 .xlsx（ZIP）压缩结构');
  }

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const entries = new Map();

  let offset = cdOffset;
  for (let i = 0; i < totalEntries && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const compression = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');

    offset += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > buf.length) continue;
    const compressed = buf.subarray(dataStart, dataStart + compSize);

    let data = null;
    try {
      if (compression === 0) {
        data = compressed;
      } else if (compression === 8) {
        data = zlib.inflateRawSync(compressed);
      }
    } catch (_) {
      throw new Error('压缩数据解压失败，该 .xlsx 文件可能已损坏或受密码保护，请用 Excel / WPS 另存为无密码的 .xlsx 后重试');
    }
    if (data) {
      entries.set(name.replace(/\\/g, '/'), data);
    }
  }
  return entries;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRe = /<(?:[\w-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?si>/gi;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1];
    const parts = [];
    const tRe = /<(?:[\w-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?t>/gi;
    let tm;
    while ((tm = tRe.exec(inner)) !== null) {
      parts.push(decodeXmlEntities(tm[1]));
    }
    strings.push(parts.join(''));
  }
  return strings;
}

function parseSheetXml(xml, sharedStrings) {
  const rowMap = new Map();
  let maxRow = 0;
  let maxCol = 0;

  // 提取所有行与单元格（兼容默认与带命名空间前缀的 OpenXML，如 <x:row> / <x:c>）
  const rowRe = /<(?:[\w-]+:)?row\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?row>/gi;
  let rm;
  let autoRow = 0;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowAttrs = rm[1];
    const rowInner = rm[2];
    const rAttr = /\br="(\d+)"/i.exec(rowAttrs);
    const rowIdx = rAttr ? parseInt(rAttr[1], 10) - 1 : autoRow;
    autoRow = rowIdx + 1;
    if (rowIdx > maxRow) maxRow = rowIdx;

    if (!rowMap.has(rowIdx)) rowMap.set(rowIdx, new Map());
    const colMap = rowMap.get(rowIdx);

    // 匹配自闭合或完整 <c> 单元格
    const cellRe = /<(?:[\w-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?c>)/gi;
    let cm;
    let autoCol = 0;
    while ((cm = cellRe.exec(rowInner)) !== null) {
      const cAttrs = cm[1];
      const cInner = cm[2] || '';
      const refMatch = /\br="([A-Z]+\d+)"/i.exec(cAttrs);
      const parsedRef = refMatch ? parseCellRef(refMatch[1]) : null;
      const colIdx = parsedRef ? parsedRef.col : autoCol;
      autoCol = colIdx + 1;
      if (colIdx > maxCol) maxCol = colIdx;

      const typeMatch = /\bt="([^"]+)"/i.exec(cAttrs);
      const cellType = typeMatch ? typeMatch[1] : '';

      let val = '';
      if (cellType === 's') {
        const vMatch = /<(?:[\w-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?v>/i.exec(cInner);
        if (vMatch) {
          const idx = parseInt(vMatch[1].trim(), 10);
          val = sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
        }
      } else if (cellType === 'inlineStr') {
        const parts = [];
        const tRe = /<(?:[\w-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?t>/gi;
        let tm;
        while ((tm = tRe.exec(cInner)) !== null) parts.push(decodeXmlEntities(tm[1]));
        val = parts.join('');
      } else if (cellType === 'b') {
        const vMatch = /<(?:[\w-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?v>/i.exec(cInner);
        val = vMatch && vMatch[1].trim() === '1' ? '是' : '否';
      } else {
        const vMatch = /<(?:[\w-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?v>/i.exec(cInner);
        if (vMatch) val = decodeXmlEntities(vMatch[1]);
      }

      colMap.set(colIdx, cleanText(val));
    }
  }

  // 解析合并单元格并自动向下/向右填充（仅对单列纵向合并或合理范围填充，避免大标题跨全行污染）
  const merges = [];
  const mergeRe = /<(?:[\w-]+:)?mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"/gi;
  let mm;
  while ((mm = mergeRe.exec(xml)) !== null) {
    const start = parseCellRef(mm[1]);
    const end = parseCellRef(mm[2]);
    if (start && end) merges.push({ start, end });
  }

  for (const { start, end } of merges) {
    const baseVal = rowMap.get(start.row)?.get(start.col) || '';
    if (!baseVal) continue;
    const colSpan = end.col - start.col + 1;
    const rowSpan = end.row - start.row + 1;
    // 如果是纵向合并（例如合并了学年、校区、学院列），自动填充到每一行
    if (colSpan === 1 && rowSpan > 1 && rowSpan <= 200) {
      for (let r = start.row + 1; r <= end.row; r++) {
        if (!rowMap.has(r)) rowMap.set(r, new Map());
        if (!rowMap.get(r).get(start.col)) {
          rowMap.get(r).set(start.col, baseVal);
        }
      }
    }
  }

  const grid = [];
  const colCount = Math.min(maxCol + 1, 60);
  for (let r = 0; r <= maxRow; r++) {
    const colMap = rowMap.get(r);
    const arr = new Array(colCount).fill('');
    if (colMap) {
      for (const [c, v] of colMap.entries()) {
        if (c < colCount) arr[c] = v;
      }
    }
    grid.push(arr);
  }
  return grid;
}

function parseXlsxBuffer(buf) {
  const entries = readZipEntries(buf);
  const ssXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  const sharedStrings = parseSharedStrings(ssXml);

  const wbXml = entries.get('xl/workbook.xml')?.toString('utf8') || '';
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';

  // 构建 rId -> Target 映射（兼容自闭合或成对标签）
  const relMap = new Map();
  const relRe = /<(?:[\w-]+:)?Relationship\b([^>]+?)(?:\/>|>)/gi;
  let relM;
  while ((relM = relRe.exec(relsXml)) !== null) {
    const attrs = relM[1];
    const id = /\bId="([^"]+)"/i.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/i.exec(attrs)?.[1];
    if (id && target) {
      const normalized = target.startsWith('/') ? target.slice(1) : (target.startsWith('xl/') ? target : `xl/${target}`);
      relMap.set(id, normalized);
    }
  }

  const sheets = [];
  const sheetRe = /<(?:[\w-]+:)?sheet\b([^>]+?)(?:\/>|>)/gi;
  let sm;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const attrs = sm[1];
    const name = decodeXmlEntities(/\bname="([^"]+)"/i.exec(attrs)?.[1] || `Sheet${sheets.length + 1}`);
    const rId = /\b(?:[\w-]+:)?id="([^"]+)"/i.exec(attrs)?.[1];
    const targetPath = (rId && relMap.get(rId)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const sheetBuf = entries.get(targetPath);
    if (sheetBuf) {
      sheets.push({ name, grid: parseSheetXml(sheetBuf.toString('utf8'), sharedStrings) });
    }
  }

  // 兜底：若 workbook.xml 异常，直接扫描 xl/worksheets/sheet*.xml
  if (sheets.length === 0) {
    for (const [k, v] of entries.entries()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) {
        sheets.push({ name: path.basename(k, '.xml'), grid: parseSheetXml(v.toString('utf8'), sharedStrings) });
      }
    }
  }

  return sheets;
}

// ==================== 2. CSV / TSV / HTML-XLS / SpreadsheetML 解析器 ====================

function decodeTextSmart(buf) {
  // 检查 UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  // 尝试严格 UTF-8 解码，失败则回退中文 Windows 常见 GB18030
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (_) {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch (__) {
      return buf.toString('utf8');
    }
  }
}

function parseCsvText(text) {
  // 自动识别分隔符（逗号或制表符）
  const firstLine = (text.split(/\r?\n/)[0] || '');
  const sep = (firstLine.split('\t').length > firstLine.split(',').length) ? '\t' : ',';

  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        row.push(cleanText(cur));
        cur = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cleanText(cur));
        rows.push(row);
        row = [];
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cleanText(cur));
    rows.push(row);
  }
  return [{ name: 'CSV', grid: rows }];
}

function parseHtmlTableText(text) {
  const grid = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let tm;
  while ((tm = trRe.exec(text)) !== null) {
    const row = [];
    const cellRe = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
    let cm;
    while ((cm = cellRe.exec(tm[1])) !== null) {
      const plain = decodeXmlEntities(cm[1].replace(/<[^>]+>/g, ''));
      row.push(cleanText(plain));
    }
    if (row.length > 0) grid.push(row);
  }
  return [{ name: 'HTML表格', grid }];
}

function parseSpreadsheetMlText(text) {
  const sheets = [];
  const wsRe = /<Worksheet\b([^>]*)>([\s\S]*?)<\/Worksheet>/gi;
  let wm;
  while ((wm = wsRe.exec(text)) !== null) {
    const name = decodeXmlEntities(/ss:Name="([^"]+)"/i.exec(wm[1])?.[1] || `Sheet${sheets.length + 1}`);
    const grid = [];
    const rowRe = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
    let rm;
    while ((rm = rowRe.exec(wm[2])) !== null) {
      const row = [];
      const cellRe = /<Cell\b([^>]*)>([\s\S]*?)<\/Cell>/gi;
      let cm;
      let colIdx = 0;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        const idxAttr = /ss:Index="(\d+)"/i.exec(cm[1]);
        if (idxAttr) colIdx = parseInt(idxAttr[1], 10) - 1;
        while (row.length < colIdx) row.push('');
        const dataM = /<Data\b[^>]*>([\s\S]*?)<\/Data>/i.exec(cm[2]);
        row[colIdx] = dataM ? cleanText(decodeXmlEntities(dataM[1])) : '';
        colIdx++;
      }
      grid.push(row);
    }
    sheets.push({ name, grid });
  }
  return sheets;
}

// ==================== 3. 智能表头识别 + 列映射 + 内容特征兜底 ====================

function normalizeHeader(h) {
  return cleanText(h).replace(/[\s\n\r（）()【】\[\]:：_\-]/g, '').toLowerCase();
}

function scoreHeaderMatch(headerText, fieldDef) {
  const raw = cleanText(headerText);
  if (!raw || raw.length > 24) return 0;
  const norm = normalizeHeader(raw);
  if (!norm) return 0;

  for (const ex of fieldDef.exact) {
    if (norm === normalizeHeader(ex)) return 100;
  }
  for (const fz of fieldDef.fuzzy) {
    const nf = normalizeHeader(fz);
    if (norm.includes(nf)) {
      // 防止“课程性质”误匹配“课程名称”
      if (fieldDef.key === '课程名称' && (norm.includes('性质') || norm.includes('类别') || norm.includes('归属') || norm.includes('代码') || norm.includes('学院'))) {
        continue;
      }
      return 65;
    }
  }
  return 0;
}

/**
 * 扫描前 15 行，自动定位最可信的表头行
 */
function detectHeaderRow(grid) {
  let bestRowIdx = -1;
  let bestScore = 0;
  let bestMatchedFields = 0;

  const limit = Math.min(15, grid.length);
  for (let r = 0; r < limit; r++) {
    const cells = grid[r] || [];
    const nonEmpty = cells.filter((c) => cleanText(c) !== '');
    if (nonEmpty.length < 2) continue;

    let rowScore = 0;
    const matchedKeys = new Set();
    for (const cell of cells) {
      let cellBest = 0;
      let cellKey = null;
      for (const fd of FIELD_DEFS) {
        const s = scoreHeaderMatch(cell, fd);
        if (s > cellBest) {
          cellBest = s;
          cellKey = fd.key;
        }
      }
      if (cellKey && cellBest >= 65 && !matchedKeys.has(cellKey)) {
        matchedKeys.add(cellKey);
        rowScore += cellBest;
      }
    }

    // 必须至少命中“课程名称”或 >=3 个已知字段才认定为有效课程表头
    if ((matchedKeys.has('课程名称') && matchedKeys.size >= 2) || matchedKeys.size >= 3) {
      if (rowScore > bestScore || (rowScore === bestScore && matchedKeys.size > bestMatchedFields)) {
        bestScore = rowScore;
        bestRowIdx = r;
        bestMatchedFields = matchedKeys.size;
      }
    }
  }

  return { headerRowIdx: bestRowIdx, score: bestScore, matchedCount: bestMatchedFields };
}

/**
 * 生成列映射（表头名称匹配 + 采样内容特征兜底推断）
 */
function buildColumnMapping(headers, sampleRows) {
  const mapping = {}; // fieldKey -> colIdx
  const usedCols = new Set();

  // 第一轮：精确匹配
  for (const fd of FIELD_DEFS) {
    for (let c = 0; c < headers.length; c++) {
      if (usedCols.has(c)) continue;
      if (scoreHeaderMatch(headers[c], fd) === 100) {
        mapping[fd.key] = c;
        usedCols.add(c);
        break;
      }
    }
  }

  // 第二轮：模糊匹配
  for (const fd of FIELD_DEFS) {
    if (mapping[fd.key] !== undefined) continue;
    for (let c = 0; c < headers.length; c++) {
      if (usedCols.has(c)) continue;
      if (scoreHeaderMatch(headers[c], fd) >= 65) {
        mapping[fd.key] = c;
        usedCols.add(c);
        break;
      }
    }
  }

  // 第三轮：基于数据列内容特征兜底（兼容无规范表头或改名列）
  const samples = sampleRows.slice(0, 20);
  if (samples.length > 0) {
    for (let c = 0; c < headers.length; c++) {
      if (usedCols.has(c)) continue;
      const vals = samples.map((r) => cleanText(r[c])).filter(Boolean);
      if (vals.length === 0) continue;

      const ratio = (pred) => vals.filter(pred).length / vals.length;

      if (mapping['学分'] === undefined && ratio((v) => /^(?:0\.5|1(?:\.0)?|1\.5|2(?:\.0)?|2\.5|3(?:\.0)?|4(?:\.0)?)(?:学分|分)?$/.test(v)) >= 0.7) {
        mapping['学分'] = c; usedCols.add(c); continue;
      }
      if (mapping['校区名称'] === undefined && ratio((v) => /(校区|网络课程|线上)/.test(v)) >= 0.5) {
        mapping['校区名称'] = c; usedCols.add(c); continue;
      }
      if (mapping['课程归属'] === undefined && ratio((v) => /(模块|通识|文化|素养|艺术|史|生态|伦理|创新)/.test(v)) >= 0.5) {
        mapping['课程归属'] = c; usedCols.add(c); continue;
      }
      if (mapping['课程代码'] === undefined && ratio((v) => /^[A-Za-z0-9]{6,14}$/.test(v)) >= 0.65) {
        mapping['课程代码'] = c; usedCols.add(c); continue;
      }
      if (mapping['选课年级'] === undefined && ratio((v) => /20\d{2}.*级/.test(v)) >= 0.5) {
        mapping['选课年级'] = c; usedCols.add(c); continue;
      }
      if (mapping['上课时间'] === undefined && ratio((v) => /星期[一二三四五六日天]|周[一二三四五六日天]/.test(v)) >= 0.4) {
        mapping['上课时间'] = c; usedCols.add(c); continue;
      }
    }
  }

  return mapping;
}

// ==================== 4. 数据清洗与标准化 ====================

function cleanTeacher(raw) {
  const s = cleanText(raw);
  if (!s) return '';
  // 清洗类似 "19781228/陆招英" 或 "19781228/陆招英;19800101/张三" 中的工号前缀
  return s
    .split(/[;；,，]/)
    .map((part) => {
      const p = part.trim();
      const slash = p.indexOf('/');
      if (slash > 0 && /^\d{4,}$/.test(p.slice(0, slash).trim())) {
        return p.slice(slash + 1).trim();
      }
      return p;
    })
    .filter(Boolean)
    .join(';');
}

function parseCreditNum(raw) {
  const m = String(raw || '').match(/\d+(?:\.\d+)?/);
  if (!m) return 1.5; // 若表中未提供学分列，默认按常见 1.5 学分并保留
  const v = parseFloat(m[0]);
  return Number.isFinite(v) && v > 0 && v <= 10 ? v : 1.5;
}

function parseCapacityNum(raw) {
  const m = String(raw || '').match(/\d+/);
  return m ? parseInt(m[0], 10) : 0;
}

function inferTitleFromFile(filePath, courses) {
  const baseName = path.basename(filePath, path.extname(filePath));
  const years = Array.from(new Set(courses.map((c) => c['学年']).filter((y) => /^20\d{2}-20\d{2}$/.test(y))));
  const sems = Array.from(new Set(courses.map((c) => String(c['学期'] || '')).filter((s) => /^[123]$/.test(s))));

  if (years.length === 1 && sems.length === 1) {
    const semText = sems[0] === '1' ? '第一学期' : sems[0] === '2' ? '第二学期' : `第${sems[0]}学期`;
    return `${years[0]}学年${semText}全校通识选修课可选课程`;
  }

  const m = /(20\d{2}-20\d{2})[-_\s]?([12])/.exec(baseName);
  if (m) {
    const semText = m[2] === '1' ? '第一学期' : '第二学期';
    return `${m[1]}学年${semText}全校通识选修课可选课程`;
  }

  return baseName || '自定义导入全校通识选修课可选课程';
}

function inferSheetContext(sheetName) {
  const s = cleanText(sheetName);
  const ctx = { campus: '', grade: '' };
  if (/网络/.test(s)) ctx.campus = '网络课程';
  else if (/北校区/.test(s)) ctx.campus = '北校区';
  else if (/南校区/.test(s)) ctx.campus = '南校区';
  else if (/鼓山/.test(s)) ctx.campus = '鼓山校区';

  const gm = /(20\d{2}(?:[、,，\-~至]20\d{2})*级)/.exec(s);
  if (gm) ctx.grade = gm[1];
  return ctx;
}

function isNoiseRow(courseName, rawRow) {
  const name = cleanText(courseName);
  if (!name) return true;
  // 跳过重复表头、底部注记、合计汇总行
  if (/^(课程名称|课程|课名|合计|总计|小计|备注|注[:：]|说明[:：]|\d+[、.．]\s*)/.test(name)) return true;
  if (name.length > 65 && /(选课|通知|要求|退选|补选|注意)/.test(name)) return true;
  const nonEmptyCols = rawRow.filter((v) => cleanText(v) !== '').length;
  if (nonEmptyCols <= 1) return true;
  return false;
}

const MAX_FILE_BYTES = 30 * 1024 * 1024; // 30 MB 上限，避免误拖入超大非课表文件导致卡顿

function findFallbackHeaderRow(grid) {
  const limit = Math.min(15, grid.length);
  let bestIdx = 0;
  let bestCount = -1;
  for (let r = 0; r < limit; r++) {
    const count = (grid[r] || []).filter((v) => cleanText(v) !== '').length;
    if (count > bestCount) {
      bestCount = count;
      bestIdx = r;
    }
  }
  return bestIdx;
}

/**
 * 统一入口：解析文件并返回完整结构化课程、表头与映射信息（支持传入 customMapping 与 headerRowOverride 重解析）
 */
function parseCourseFile(filePath, customMapping = null, headerRowOverride = null) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('找不到所选文件，请重新选择');
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    throw new Error(`无法读取文件信息：${err.message}`);
  }
  if (!stat.isFile()) {
    throw new Error('请选择具体的选课表文件（暂不支持直接拖入文件夹）');
  }
  if (stat.size === 0) {
    throw new Error('所选文件为空，请确认是否下载完整');
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`文件过大（${(stat.size / 1024 / 1024).toFixed(1)} MB），仅支持 30 MB 以内的选课表格文件`);
  }

  const ext = path.extname(filePath).toLowerCase();
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EACCES' || err.code === 'EPERM')) {
      throw new Error('无法读取文件：该文件可能正被 Excel / WPS 占用，请先关闭表格软件或另存一份后再导入');
    }
    throw new Error(`读取文件失败：${err.message}`);
  }

  // JSON 直接解析
  if (ext === '.json') {
    let raw;
    try {
      raw = JSON.parse(decodeTextSmart(buf));
    } catch (_) {
      throw new Error('JSON 文件格式损坏，无法解析，请检查文件内容是否完整');
    }
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw.courses) ? raw.courses : [];
    if (arr.length === 0) throw new Error('JSON 文件中未找到有效的课程数组');
    const courses = arr
      .map((item) => ({
        '学年': cleanText(item['学年'] || ''),
        '学期': item['学期'] || '',
        '校区名称': cleanText(item['校区名称'] || item['校区'] || '未标明校区'),
        '开课学院': cleanText(item['开课学院'] || item['学院'] || ''),
        '课程代码': cleanText(item['课程代码'] || item['课程号'] || ''),
        '课程名称': cleanText(item['课程名称'] || item['课程'] || ''),
        '课程类别': cleanText(item['课程类别'] || '通识选修课'),
        '课程性质': cleanText(item['课程性质'] || '全校性公共选修课'),
        '课程归属': cleanText(item['课程归属'] || item['模块'] || '未分类模块'),
        '学分': parseCreditNum(item['学分']),
        '教师': cleanTeacher(item['教师'] || ''),
        '任务人数': parseCapacityNum(item['任务人数']),
        '上课时间': cleanText(item['上课时间'] || ''),
        '上课地点': cleanText(item['上课地点'] || ''),
        '备注': cleanText(item['备注'] || ''),
        '选课年级': cleanText(item['选课年级'] || '全年级可选')
      }))
      .filter((c) => c['课程名称']);

    if (courses.length === 0) {
      throw new Error('JSON 中缺少「课程名称」字段，无法识别有效课程');
    }

    return {
      ok: true,
      filePath,
      fileName: path.basename(filePath),
      format: 'JSON',
      suggestedTitle: (raw && raw.meta && raw.meta.title) || inferTitleFromFile(filePath, courses),
      headers: [],
      mapping: {},
      sheetsSummary: [{ name: 'JSON', count: courses.length }],
      skippedCount: arr.length - courses.length,
      stoppedCount: 0,
      needsManualMapping: false,
      courses
    };
  }

  let sheets = [];
  let format = ext.toUpperCase().replace('.', '');
  const isZipSig = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const isOle2Sig = buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;

  if (isZipSig) {
    format = 'XLSX';
    sheets = parseXlsxBuffer(buf);
  } else if (isOle2Sig) {
    if (ext === '.xlsx') {
      throw new Error('该 .xlsx 文件已设置打开密码或加密保护，请先用 Excel / WPS 取消密码并另存为无密码 .xlsx 后再导入');
    }
    throw new Error('检测到旧版 Excel 97-2003 二进制 .xls 格式。请用 Excel 或 WPS 打开该文件并「另存为 .xlsx（或 .csv）」后再导入，即可完美解析。');
  } else if (ext === '.xlsx') {
    // 有些导出文件虽然叫 .xlsx，但实质上是 HTML 或 CSV
    const text = decodeTextSmart(buf);
    if (/<Workbook\b/i.test(text) && /<Worksheet\b/i.test(text)) {
      format = 'XML-XLS';
      sheets = parseSpreadsheetMlText(text);
    } else if (/<table\b/i.test(text)) {
      format = 'HTML-XLS';
      sheets = parseHtmlTableText(text);
    } else {
      throw new Error('该文件不是有效的 .xlsx 格式，请用 Excel / WPS 打开后重新「另存为 .xlsx」再导入');
    }
  } else if (ext === '.csv' || ext === '.tsv' || ext === '.txt') {
    format = 'CSV';
    sheets = parseCsvText(decodeTextSmart(buf));
  } else if (ext === '.xls' || ext === '.html' || ext === '.htm' || ext === '.xml') {
    const text = decodeTextSmart(buf);
    if (/<Workbook\b/i.test(text) && /<Worksheet\b/i.test(text)) {
      format = 'XML-XLS';
      sheets = parseSpreadsheetMlText(text);
    } else if (/<table\b/i.test(text)) {
      format = 'HTML-XLS';
      sheets = parseHtmlTableText(text);
    } else {
      format = 'CSV';
      sheets = parseCsvText(text);
    }
  } else {
    throw new Error(`暂不支持 ${ext || '未知'} 格式，请导入 .xlsx、.xls、.csv 或 .json 选课表`);
  }

  const normalizedHeaderOverride = Number.isInteger(headerRowOverride) && headerRowOverride >= 0 ? headerRowOverride : null;
  const allCourses = [];
  const sheetsSummary = [];
  let primaryHeaders = [];
  let primaryMapping = {};
  let primaryHeaderRowIdx = 0;
  let primaryRowPreviews = [];
  let skippedCount = 0;
  let stoppedCount = 0;

  for (const sheet of sheets) {
    const grid = sheet.grid || [];
    if (grid.length < 2) continue;

    let headerRowIdx = normalizedHeaderOverride !== null && normalizedHeaderOverride < grid.length
      ? normalizedHeaderOverride
      : detectHeaderRow(grid).headerRowIdx;

    if (headerRowIdx < 0) {
      // 如果用户手动传入了映射但表头自动识别失败，回退至信息最丰富的候选行
      if (customMapping) {
        headerRowIdx = findFallbackHeaderRow(grid);
      } else {
        continue;
      }
    }

    const headers = grid[headerRowIdx].map((h, i) => cleanText(h) || `第${i + 1}列`);
    const dataRows = grid.slice(headerRowIdx + 1);
    const autoMapping = buildColumnMapping(headers, dataRows);
    const effectiveMapping = customMapping ? { ...autoMapping, ...customMapping } : autoMapping;

    if (primaryHeaders.length === 0) {
      primaryHeaders = headers;
      primaryMapping = effectiveMapping;
      primaryHeaderRowIdx = headerRowIdx;
      primaryRowPreviews = grid.slice(0, Math.min(12, grid.length)).map((r, idx) => ({
        rowIndex: idx,
        preview: r.map(cleanText).filter(Boolean).slice(0, 4).join(' / ').slice(0, 42) || '（空行）'
      }));
    }

    const sheetCtx = inferSheetContext(sheet.name);
    let sheetCourseCount = 0;

    for (const row of dataRows) {
      const getVal = (key) => {
        const colIdx = effectiveMapping[key];
        if (colIdx === undefined || colIdx === null || colIdx < 0) return '';
        return cleanText(row[colIdx]);
      };

      const name = getVal('课程名称');
      if (isNoiseRow(name, row)) {
        if (row.some((v) => cleanText(v) !== '')) skippedCount++;
        continue;
      }

      const status = getVal('选课状态');
      if (status && /(停开|不可选|取消|关闭)/.test(status)) {
        stoppedCount++;
        continue;
      }

      const code = getVal('课程代码');
      const nature = getVal('课程性质') || (code.startsWith('G') ? '通识拓展课程' : '全校性公共选修课');
      const note = getVal('备注');
      const rawTime = getVal('上课时间');
      const rawLoc = getVal('上课地点');
      let campus = getVal('校区名称') || sheetCtx.campus;
      if (!campus) {
        if (/超星|网络|线上|学习通/.test(`${note} ${rawTime} ${getVal('教师')}`)) campus = '网络课程';
        else campus = '未标明校区';
      }

      let targetGrade = getVal('选课年级') || sheetCtx.grade;
      if (!targetGrade) {
        if (nature.includes('通识拓展') || /^G(?:CX|\d)/i.test(code)) targetGrade = '2026级';
        else targetGrade = '全年级可选';
      }

      const course = {
        '学年': getVal('学年'),
        '学期': getVal('学期') ? (Number(getVal('学期')) || getVal('学期')) : '',
        '校区名称': campus,
        '开课学院': getVal('开课学院'),
        '课程代码': code,
        '课程名称': name,
        '课程类别': getVal('课程类别') || '通识选修课',
        '课程性质': nature,
        '课程归属': getVal('课程归属') || '未分类模块',
        '学分': parseCreditNum(getVal('学分')),
        '教师': cleanTeacher(getVal('教师')),
        '任务人数': parseCapacityNum(getVal('任务人数')),
        '上课时间': rawTime,
        '上课地点': rawLoc,
        '备注': note,
        '选课年级': targetGrade
      };

      allCourses.push(course);
      sheetCourseCount++;
    }

    if (sheetCourseCount > 0) {
      sheetsSummary.push({ name: sheet.name, headerRow: headerRowIdx + 1, count: sheetCourseCount });
    }
  }

  // 若未能自动识别出有效课程，但表格里确实有数据，返回手动列映射模式，让用户在弹窗中直接指定表头行与「课程名称」列
  if (allCourses.length === 0) {
    const firstNonEmptySheet = sheets.find((s) => (s.grid || []).length >= 2);
    if (!firstNonEmptySheet) {
      throw new Error('表格内容为空或行数不足，请确认选课表文件是否完整');
    }

    const grid = firstNonEmptySheet.grid;
    const fallbackIdx = primaryHeaders.length > 0
      ? primaryHeaderRowIdx
      : (normalizedHeaderOverride !== null && normalizedHeaderOverride < grid.length
        ? normalizedHeaderOverride
        : findFallbackHeaderRow(grid));
    const fallbackHeaders = primaryHeaders.length > 0
      ? primaryHeaders
      : (grid[fallbackIdx] || []).map((h, i) => cleanText(h) || `第${i + 1}列`);
    const fallbackMapping = primaryHeaders.length > 0
      ? primaryMapping
      : buildColumnMapping(fallbackHeaders, grid.slice(fallbackIdx + 1));
    const rowPreviews = primaryRowPreviews.length > 0
      ? primaryRowPreviews
      : grid.slice(0, Math.min(12, grid.length)).map((r, idx) => ({
        rowIndex: idx,
        preview: r.map(cleanText).filter(Boolean).slice(0, 4).join(' / ').slice(0, 42) || '（空行）'
      }));

    return {
      ok: true,
      needsManualMapping: true,
      warning: '未能自动识别到有效课程行，请在下方选择正确的「表头所在行」与「课程名称」对应列。',
      filePath,
      fileName: path.basename(filePath),
      format,
      suggestedTitle: inferTitleFromFile(filePath, []),
      headerRowIdx: fallbackIdx,
      rowPreviews,
      headers: fallbackHeaders,
      mapping: fallbackMapping,
      fieldDefs: FIELD_DEFS.map(({ key, label, required }) => ({ key, label, required })),
      sheetsSummary: [{ name: firstNonEmptySheet.name, headerRow: fallbackIdx + 1, count: 0 }],
      skippedCount,
      stoppedCount,
      courses: []
    };
  }

  return {
    ok: true,
    needsManualMapping: false,
    warning: '',
    filePath,
    fileName: path.basename(filePath),
    format,
    suggestedTitle: inferTitleFromFile(filePath, allCourses),
    headerRowIdx: primaryHeaderRowIdx,
    rowPreviews: primaryRowPreviews,
    headers: primaryHeaders,
    mapping: primaryMapping,
    fieldDefs: FIELD_DEFS.map(({ key, label, required }) => ({ key, label, required })),
    sheetsSummary,
    skippedCount,
    stoppedCount,
    courses: allCourses
  };
}

module.exports = { parseCourseFile, FIELD_DEFS };
