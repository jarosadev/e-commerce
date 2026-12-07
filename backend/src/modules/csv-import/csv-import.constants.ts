export const CSV_IMPORTS_QUEUE = 'csv-imports';

export const CSV_IMPORT_JOBS = {
  PROCESS_FILE: 'process-csv-import',
} as const;

export const CSV_TEMPLATE_COLUMNS = [
  'product_slug',
  'product_name',
  'category_slug',
  'brand',
  'short_description',
  'is_wholesale_only',
  'min_order_qty',
  'is_featured',
  'variant_sku',
  'variant_title',
  'attributes_json',
  'retail_price',
  'compare_at_price',
  'stock_on_hand',
  'low_stock_threshold',
  'wholesale_tiers',
] as const;

export interface CsvImportRowError {
  rowNumber: number;
  productSlug: string;
  sku: string;
  error: string;
}

export interface CsvImportJobPayload {
  jobId: string;
  tenantId: string;
  inlineCsvContent?: string;
}
