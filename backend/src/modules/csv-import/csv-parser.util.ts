import * as ExcelJS from 'exceljs';
import { CSV_TEMPLATE_COLUMNS } from './csv-import.constants';

export interface ParsedWholesaleTier {
  minQuantity: number;
  maxQuantity: number | null;
  unitPrice: number;
  label: string | null;
}

/**
 * Escapes a value per RFC-4180 and neutralizes OWASP CSV formula injection
 * (`=`, `+`, `-`, `@`, `\t`, `\r`) for non-numeric strings.
 */
export function escapeCsvCell(value: unknown, sanitizeFormula = true): string {
  if (value === null || value === undefined) {
    return '';
  }

  let str = String(value);

  if (
    sanitizeFormula &&
    typeof value === 'string' &&
    str.length > 0 &&
    /^[=+\-@\t\r]/.test(str) &&
    !/^-?\d+(\.\d+)?$/.test(str.trim())
  ) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * RFC-4180 compliant CSV parser supporting UTF-8 BOM, quoted multiline values,
 * escaped quotes (`""`), and case-insensitive header normalization.
 */
export function parseCsvText(rawText: string): Record<string, string>[] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        const next = text[i + 1];
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  const nonEmptyRows = rows.filter((row) => row.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) {
    return [];
  }

  const headers = nonEmptyRows[0].map((h) => h.trim().toLowerCase());
  const records: Record<string, string>[] = [];

  for (let r = 1; r < nonEmptyRows.length; r++) {
    const cells = nonEmptyRows[r];
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key) continue;
      record[key] = (cells[c] ?? '').trim();
    }
    records.push(record);
  }

  return records;
}

export async function parseExcelOrCsvBuffer(
  buffer: Buffer,
  fileNameOrKey: string,
): Promise<Record<string, string>[]> {
  const lower = fileNameOrKey.toLowerCase();
  const isZipMagic =
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04;

  if (lower.endsWith('.xlsx') || isZipMagic) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      return [];
    }

    const headers: string[] = [];
    const records: Record<string, string>[] = [];

    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const values = row.values as Array<unknown>;
      if (rowNumber === 1) {
        for (let i = 1; i < values.length; i++) {
          headers[i] = cellValueToString(values[i]).trim().toLowerCase();
        }
        return;
      }

      const record: Record<string, string> = {};
      let hasValue = false;
      for (let i = 1; i < headers.length; i++) {
        const key = headers[i];
        if (!key) continue;
        const val = cellValueToString(values[i]).trim();
        if (val) hasValue = true;
        record[key] = val;
      }
      if (hasValue) {
        records.push(record);
      }
    });

    return records;
  }

  return parseCsvText(buffer.toString('utf8'));
}

function cellValueToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === 'object') {
    const record = val as Record<string, unknown>;
    if (typeof record.text === 'string') return record.text;
    if (record.result !== undefined) return cellValueToString(record.result);
    if (Array.isArray(record.richText)) {
      return record.richText
        .map((part) =>
          typeof (part as { text?: unknown }).text === 'string'
            ? (part as { text: string }).text
            : '',
        )
        .join('');
    }
  }
  return '';
}

/**
 * Parses wholesale tiers from either:
 *  - Compact pipe format: `6-11:18.50:Media Docena|12+:15.00:Docena` or `6:18.50:Mayorista`
 *  - JSON array format: `[{"minQuantity":6,"maxQuantity":11,"unitPrice":18.5,"label":"Media Docena"}]`
 */
export function parseWholesaleTiersCell(raw: string): ParsedWholesaleTier[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }

  let parsed: ParsedWholesaleTier[];

  if (trimmed.startsWith('[')) {
    let json: unknown;
    try {
      json = JSON.parse(trimmed);
    } catch {
      throw new Error('wholesale_tiers contiene JSON inválido.');
    }
    if (!Array.isArray(json)) {
      throw new Error('wholesale_tiers JSON debe ser un arreglo.');
    }
    parsed = json.map((item, idx) => {
      if (typeof item !== 'object' || item === null) {
        throw new Error(`Tramo mayorista #${idx + 1} inválido.`);
      }
      const obj = item as Record<string, unknown>;
      const minQuantity = Number(obj.minQuantity);
      const maxQuantity =
        obj.maxQuantity === null || obj.maxQuantity === undefined || obj.maxQuantity === ''
          ? null
          : Number(obj.maxQuantity);
      const unitPrice = Number(obj.unitPrice);
      const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : null;
      return { minQuantity, maxQuantity, unitPrice, label };
    });
  } else {
    const parts = trimmed
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
    parsed = parts.map((segment) => {
      const tokens = segment.split(':').map((t) => t.trim());
      if (tokens.length < 2) {
        throw new Error(`Formato de tramo inválido "${segment}". Usa min[-max]:precio[:etiqueta].`);
      }
      const rangeToken = tokens[0];
      const priceToken = tokens[1];
      const labelToken = tokens.slice(2).join(':').trim() || null;

      let minQuantity: number;
      let maxQuantity: number | null = null;

      if (rangeToken.includes('-')) {
        const [minStr, maxStr] = rangeToken.split('-');
        minQuantity = Number(minStr);
        maxQuantity = Number(maxStr);
      } else {
        minQuantity = Number(rangeToken.replace(/\+$/, ''));
      }

      const unitPrice = Number(priceToken);
      return { minQuantity, maxQuantity, unitPrice, label: labelToken };
    });
  }

  for (const tier of parsed) {
    if (!Number.isInteger(tier.minQuantity) || tier.minQuantity < 2) {
      throw new Error(
        `Cantidad mínima mayorista inválida (${tier.minQuantity}); debe ser entero >= 2.`,
      );
    }
    if (
      tier.maxQuantity !== null &&
      (!Number.isInteger(tier.maxQuantity) || tier.maxQuantity < tier.minQuantity)
    ) {
      throw new Error(
        `Cantidad máxima mayorista inválida (${tier.maxQuantity}) para mínimo ${tier.minQuantity}.`,
      );
    }
    if (!Number.isFinite(tier.unitPrice) || tier.unitPrice <= 0) {
      throw new Error(`Precio unitario mayorista inválido (${tier.unitPrice}).`);
    }
  }

  parsed.sort((a, b) => a.minQuantity - b.minQuantity);
  for (let i = 1; i < parsed.length; i++) {
    const prev = parsed[i - 1];
    const curr = parsed[i];
    if (prev.maxQuantity === null || curr.minQuantity <= prev.maxQuantity) {
      throw new Error(
        `Tramos mayoristas solapados entre ${prev.minQuantity}-${prev.maxQuantity ?? '∞'} y ${curr.minQuantity}.`,
      );
    }
  }

  return parsed;
}

const TEMPLATE_SAMPLE_ROWS: ReadonlyArray<Record<(typeof CSV_TEMPLATE_COLUMNS)[number], string>> = [
  {
    product_slug: 'campera-denim-pro',
    product_name: 'Campera Denim Clásica',
    category_slug: 'camperas',
    brand: 'Urban Threads',
    short_description: 'Denim 12oz corte relajado apto venta minorista y mayorista.',
    is_wholesale_only: 'false',
    min_order_qty: '1',
    is_featured: 'true',
    variant_sku: 'CAM-DEN-M-AZUL',
    variant_title: 'Talla M / Azul',
    attributes_json: '{"talla":"M","color":"Azul"}',
    retail_price: '48.00',
    compare_at_price: '56.00',
    stock_on_hand: '35',
    low_stock_threshold: '5',
    wholesale_tiers: '6-11:38.00:Media Docena|12+:32.00:Docena Mayorista',
  },
  {
    product_slug: 'campera-denim-pro',
    product_name: 'Campera Denim Clásica',
    category_slug: 'camperas',
    brand: 'Urban Threads',
    short_description: 'Denim 12oz corte relajado apto venta minorista y mayorista.',
    is_wholesale_only: 'false',
    min_order_qty: '1',
    is_featured: 'true',
    variant_sku: 'CAM-DEN-L-AZUL',
    variant_title: 'Talla L / Azul',
    attributes_json: '{"talla":"L","color":"Azul"}',
    retail_price: '48.00',
    compare_at_price: '56.00',
    stock_on_hand: '28',
    low_stock_threshold: '5',
    wholesale_tiers: '6-11:38.00:Media Docena|12+:32.00:Docena Mayorista',
  },
];

export function buildTemplateCsv(): string {
  const headerLine = CSV_TEMPLATE_COLUMNS.join(',');
  const dataLines = TEMPLATE_SAMPLE_ROWS.map((row) =>
    CSV_TEMPLATE_COLUMNS.map((col) => escapeCsvCell(row[col], false)).join(','),
  );
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}\r\n`;
}

export async function buildTemplateXlsxBuffer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Catalogo');
  sheet.columns = CSV_TEMPLATE_COLUMNS.map((col) => ({
    header: col,
    key: col,
    width: Math.max(18, col.length + 4),
  }));
  sheet.getRow(1).font = { bold: true };
  for (const sample of TEMPLATE_SAMPLE_ROWS) {
    sheet.addRow(sample);
  }
  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
