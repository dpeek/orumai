import { Schema, type Stream } from "effect";
import { Subscription } from "effect/ui";

type Build<Model, Message> = (
  name: string,
) => (model: Model) => Subscription.Subscription<Message>;

type Entry<Model, Message> = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
  config: {
    modelToDependencies: (model: Model) => Schema.Struct<Fields>["Type"];
    dependenciesToStream: (
      dependencies: Schema.Struct<Fields>["Type"],
    ) => Stream.Stream<Message>;
  },
) => Build<Model, Message>;

export const routeSubscriptions = <Model, Message>(
  configure: (
    entry: Entry<Model, Message>,
  ) => Record<string, Build<Model, Message>>,
) =>
  Object.entries(
    configure((fields, { modelToDependencies, dependenciesToStream }) => {
      const equivalent = Schema.toEquivalence(Schema.Struct(fields));
      return (name) => {
        type Dependencies = ReturnType<typeof modelToDependencies>;
        let current:
          { dependencies: Dependencies; revision: number } | undefined;
        return (model) => {
          const dependencies = modelToDependencies(model);
          const revision =
            current === undefined
              ? 0
              : current.revision +
                (equivalent(current.dependencies, dependencies) ? 0 : 1);
          current = { dependencies, revision };
          return Subscription.make(name, revision, () =>
            dependenciesToStream(dependencies),
          );
        };
      };
    }),
  ).map(([name, build]) => build(name));
