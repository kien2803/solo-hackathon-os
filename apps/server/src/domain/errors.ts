// Domain errors carry an HTTP-ish code so routes can map them without
// knowing internals. Routes return { error, code, details? }.

export class DomainError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode = 400,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string) =>
  new DomainError('NOT_FOUND', `${what} not found`, 404);

export const invalidTransition = (from: string, to: string) =>
  new DomainError(
    'INVALID_TRANSITION',
    `Cannot transition task from '${from}' to '${to}'`,
    409,
  );

export const dependenciesNotMet = (missing: { id: string; title: string; status: string }[]) =>
  new DomainError(
    'DEPENDENCIES_NOT_MET',
    `Task dependencies are not completed: ${missing.map(m => m.id).join(', ')}`,
    409,
    missing,
  );
