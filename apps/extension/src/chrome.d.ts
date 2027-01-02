declare global {
  const chrome: {
    runtime: {
      readonly lastError?: { message?: string };
      getURL(path: string): string;
      sendMessage(message: unknown): Promise<unknown>;
      sendMessage(
        extensionId: string,
        message: unknown,
        callback: (response: unknown) => void,
      ): void;
      onMessage: {
        addListener(
          listener: (
            message: unknown,
            sender: { url?: string },
            respond: (response: unknown) => void,
          ) => boolean | undefined,
        ): void;
      };
      onMessageExternal: {
        addListener(
          listener: (
            message: unknown,
            sender: {
              origin?: string;
              frameId?: number;
              tab?: { id?: number };
            },
            respond: (response: unknown) => void,
          ) => boolean | undefined,
        ): void;
      };
    };
    storage: {
      local: {
        get(key: string): Promise<Record<string, unknown>>;
        set(values: Record<string, unknown>): Promise<void>;
        remove(key: string): Promise<void>;
        setAccessLevel(options: {
          accessLevel: "TRUSTED_CONTEXTS";
        }): Promise<void>;
      };
      session: {
        get(key: string): Promise<Record<string, unknown>>;
        set(values: Record<string, unknown>): Promise<void>;
        onChanged: {
          addListener(
            listener: (changes: Record<string, { oldValue?: unknown }>) => void,
          ): void;
          removeListener(
            listener: (changes: Record<string, { oldValue?: unknown }>) => void,
          ): void;
        };
      };
    };
    scripting: {
      executeScript<Args extends unknown[], R>(options: {
        target: { tabId: number; documentIds?: string[] };
        world: "ISOLATED";
        func: (...args: Args) => R;
        args: Args;
      }): Promise<{ frameId: number; documentId: string; result?: R }[]>;
    };
    tabs: {
      create(options: {
        active: boolean;
        url: string;
      }): Promise<{ id?: number }>;
      update(
        id: number,
        options: { active: boolean; url: string },
      ): Promise<unknown>;
      query(options: {
        active: boolean;
        currentWindow: boolean;
      }): Promise<{ id?: number; url?: string }[]>;
    };
  };
}

export {};
