export class Client {
  constructor() {
    throw new Error("PostgreSQL is not used by the D1-backed unit tests.");
  }
}

export const types = { setTypeParser: () => undefined };
