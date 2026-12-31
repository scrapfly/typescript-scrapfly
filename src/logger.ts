enum LogLevel {
  DEBUG = 'DEBUG',
  INFO = 'INFO',
  WARN = 'WARN',
  ERROR = 'ERROR',
}

/** The levels, the most verbose first. */
const LEVELS = [LogLevel.DEBUG, LogLevel.INFO, LogLevel.WARN, LogLevel.ERROR];

class Logger {
  private level: LogLevel;
  public name: string;

  constructor(name: string, level: LogLevel = LogLevel.INFO) {
    this.name = name;
    this.level = level;
  }

  debug(...args: any[]): void {
    if (this.prints(LogLevel.DEBUG)) {
      console.log(...args);
    }
  }

  info(...args: any[]): void {
    if (this.prints(LogLevel.INFO)) {
      console.info(...args);
    }
  }

  warn(...args: any[]): void {
    if (this.prints(LogLevel.WARN)) {
      console.warn(...args);
    }
  }

  error(...args: any[]): void {
    if (this.prints(LogLevel.ERROR)) {
      console.error(...args);
    }
  }

  /** Whether a line of `level` is printed at the level that is set. */
  private prints(level: LogLevel): boolean {
    return LEVELS.indexOf(level) >= LEVELS.indexOf(this.level);
  }

  setLevel(level: string): void {
    if (Object.values(LogLevel).includes(level as LogLevel)) {
      this.level = level as LogLevel;
    } else {
      console.error(`Invalid log level: ${level}`);
    }
  }
}

export default Logger;

/** Shared logger instance used by the SDK. Callers can set its log level to silence or unmute output. */
export const log: Logger = new Logger('scrapfly');
