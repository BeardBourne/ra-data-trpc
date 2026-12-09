import { zipObject } from 'es-toolkit';
import { z } from 'zod';

// Schemas for the records and form values of react-admin's resources: zod alone, so a client can import them too.

/**
 * An optional form value: react-admin's cleared input (`null`, or text of only spaces) is absent, which an `update`
 * then clears.
 */
export const raOptional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) =>
      value === null || (typeof value === 'string' && value.trim() === '')
        ? undefined
        : value,
    schema.optional()
  );

/**
 * The id of a record named by its parts, e.g. a link between two records: `raCompositeId(z.object({ projectId, email }))`
 * gives ids like `<projectId>:<email>`. The last part may hold the separator; the others may not. The parts are read
 * from strings, so a number part needs `z.coerce.number()`.
 */
export const raCompositeId = <Shape extends z.core.$ZodLooseShape>(
  parts: z.ZodObject<Shape>,
  separator = ':'
) => {
  const keys = Object.keys(parts.shape);
  const piecesOf = (id: string) => {
    const pieces = id.split(separator);
    return pieces.length < keys.length
      ? {}
      : zipObject(keys, [
          ...pieces.slice(0, keys.length - 1),
          pieces.slice(keys.length - 1).join(separator),
        ]);
  };
  return {
    /** A string whose parts are valid. */
    id: z
      .string()
      .refine((id) => parts.safeParse(piecesOf(id)).success, {
        error: `expected ${keys.map((key) => `<${key}>`).join(separator)}`,
      }),
    /** The id of these parts. */
    of: (value: z.infer<typeof parts>) =>
      keys.map((key) => String(Reflect.get(value, key))).join(separator),
    /** The parts of an id. */
    partsOf: (id: string) => parts.parse(piecesOf(id)),
  };
};
