import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().default("postgres://northstar:northstar@localhost:5433/northstar"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  // Shared data folder containing statements/ and activity/. Relative paths resolve from the backend's cwd.
  DATA_DIR: z.string().default("../data"),
  IMPORT_ON_STARTUP: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

export type Config = z.infer<typeof EnvSchema>;

export const config: Config = EnvSchema.parse(process.env);
