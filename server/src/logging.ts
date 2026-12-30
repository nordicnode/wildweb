export type LogFields = Record<string, string | number | boolean>;
export type LogLevel = "info" | "warn" | "error";

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export interface LogRecord {
  level: LogLevel;
  event: string;
  fields: LogFields;
}

export function createCaptureLogger(records: LogRecord[]): Logger {
  const write =
    (level: LogLevel) =>
    (event: string, fields: LogFields = {}) => {
      records.push({ level, event, fields });
    };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}

export function createJsonLogger(): Logger {
  const write =
    (level: LogLevel) =>
    (event: string, fields: LogFields = {}) => {
      const line = JSON.stringify({ level, event, ...fields });
      if (level === "error") {
        console.error(line);
      } else {
        console.log(line);
      }
    };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}
