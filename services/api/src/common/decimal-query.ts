import { Transform } from 'class-transformer';

const DECIMAL = /^\d+(\.\d+)?$/;

/**
 * Turns a query value written as a plain decimal into a number. Any other
 * text stays text and fails the number check, where Number() would read an
 * empty value as 0 and "0x1" as 1.
 */
export const toDecimal = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && DECIMAL.test(value) ? Number(value) : value,
  );
