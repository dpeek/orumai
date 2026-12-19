export const matchMessage =
  <Result>() =>
  <Message extends { readonly _tag: string }>(
    message: Message,
    cases: {
      readonly [Tag in Message["_tag"]]: (
        message: Extract<Message, { readonly _tag: Tag }>,
      ) => Result;
    },
  ): Result => {
    const handle = cases[message._tag as Message["_tag"]];
    return handle(
      message as Extract<Message, { readonly _tag: Message["_tag"] }>,
    );
  };
