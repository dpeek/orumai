import { trashIconPaths, uploadIconPaths } from "@orumai/ui";
import { avatar, button, DropdownMenu } from "@orumai/ui/effect";
import { Effect, Layer, Option, Schema } from "effect";
import { Command, Renderer, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlCommand } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { photoTypes } from "./company-avatar-editor.ts";
import * as People from "./people.ts";
import { SelfProfile, selfProfilePhotoPath } from "./people-contract.ts";
import * as Name from "./settings-name.ts";
import { effectView as nameEditor } from "./settings-name-view.ts";

const displayNameInputId = "account-display-name";
const pictureMenuId = "account-picture";
const pictureTriggerId = "account-picture-button";
const pictureInput = Html.ref(People.pictureInputId, "input");
const pictureControls = Html.ref("picture-controls", "div");

const Actions = UiSchema.TaggedEnum({
  EditName: { message: Name.Message },
  RetryLoad: {},
  SelectPicture: {},
  DeletePicture: {},
});
const interacted = { action: Actions };
const Events = UiSchema.TaggedEnum({ Interacted: interacted });
const Message = UiSchema.TaggedEnum({
  Interacted: interacted,
  OpenPicker: {},
  RestorePictureFocus: {},
});
const interact = (action: typeof Actions.Type) =>
  Message.Interacted({ action });

const RestorePictureFocus = Command.make(
  "RestoreAccountPictureFocus",
  { args: {} },
  () =>
    Effect.gen(function* () {
      const refs = yield* Renderer.Refs;
      const controls = yield* refs.lookup(pictureControls);
      if (Option.isNone(controls)) return;
      const { ownerDocument } = controls.value;
      if (ownerDocument.activeElement === ownerDocument.body)
        controls.value
          .querySelector<HTMLButtonElement>(`#${pictureTriggerId}`)
          ?.focus();
    }),
);

const Config = Schema.Struct({
  address: Schema.String,
  profile: Schema.NullOr(SelfProfile),
  loading: Schema.Boolean,
  draft: Schema.NullOr(Name.Draft),
  savingPicture: Schema.Boolean,
  pictureError: Schema.NullOr(Schema.String),
});

const element = CustomElement.define({
  tag: "orumai-account-profile",
  properties: { config: Schema.NullOr(Config) },
  events: { interacted: Events.cases.Interacted },
});

const ProfileEditor = Html.component({
  name: "AccountProfile",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Message,
  events: Events,
}).make({
  init: () => undefined,
  onPropsChange: ({ config }, previous) =>
    previous.config?.savingPicture && config && !config.savingPicture
      ? Message.RestorePictureFocus()
      : undefined,
  update: {
    Interacted: ($, event) => $.emit(event),
    OpenPicker: ($) =>
      $.run(
        Command.asNoop(HtmlCommand.ShowPicker.make({ ref: pictureInput })),
      ),
    RestorePictureFocus: ($) =>
      $.run(Command.asNoop(RestorePictureFocus.make({}))),
  },
  view: (h) => {
    const config = h.props.config;
    if (!config) return h.div;
    const {
      address,
      profile,
      loading,
      draft,
      savingPicture,
      pictureError,
    } = config;
    const busy = savingPicture || Boolean(draft?.flight);
    const photo = profile?.photo;
    const picture = avatar(
      h,
      {
        fallback: People.profileInitials(profile?.name ?? "", address),
        src: photo ? selfProfilePhotoPath(photo) : null,
        fit: "cover",
      },
      "account-picture-avatar",
    );

    return h.div.children(
      h.div.class("account-row").children(
        h.div.class("account-label").children("Profile picture"),
        h.div.class("account-editor").children(
          h.div
            .ref(pictureControls)
            .class("account-picture")
            .children(
              photo
                ? [
                    h.span
                      .class("account-picture-avatar")
                      .children(picture),
                    DropdownMenu(h, {
                      key: pictureMenuId,
                      props: {
                        menuId: pictureMenuId,
                        label: "Profile picture",
                        content: {
                          options: { disabled: busy },
                          items: [
                            {
                              action: "upload",
                              label: "Upload new picture",
                              iconPaths: uploadIconPaths,
                            },
                            {
                              action: "delete",
                              label: "Delete picture",
                              iconPaths: trashIconPaths,
                              destructive: true,
                            },
                          ],
                        },
                        triggers: [
                          {
                            id: pictureTriggerId,
                            label: "Profile picture",
                            className: "account-picture-trigger",
                            iconPaths: ["m6 9 6 6 6-6"],
                            iconClassName: "account-picture-chevron",
                          },
                        ],
                        triggerSize: "icon",
                        contextLabel: null,
                        rowLinkId: null,
                        hideRowTrigger: false,
                        open: null,
                      },
                      onEmit: (event) =>
                        event._tag === "Picked"
                          ? event.action === "upload"
                            ? Message.OpenPicker()
                            : interact(Actions.DeletePicture())
                          : undefined,
                    }),
                  ]
                : button(h, {
                    variant: "ghost",
                    size: "icon",
                    props: {
                      disabled: !profile || busy,
                      focusableWhenDisabled: true,
                    },
                    onPress: Message.OpenPicker(),
                  })
                    .attrs({
                      id: pictureTriggerId,
                      "aria-label": "Upload profile picture",
                    })
                    .children(picture),
              h.input
                .ref(pictureInput)
                .attrs({
                  id: People.pictureInputId,
                  type: "file",
                  accept: photoTypes.join(","),
                  hidden: "",
                })
                .on("change", interact(Actions.SelectPicture())),
            ),
          savingPicture
            ? h.p
                .class("account-hint")
                .attr("role", "status")
                .children("Saving picture…")
            : undefined,
          pictureError
            ? h.p
                .class("account-hint")
                .attr("role", "alert")
                .children(pictureError)
            : undefined,
        ),
      ),
      h.div.class("account-row").children(
        h.label
          .class("account-label")
          .attr("for", displayNameInputId)
          .children("Display name"),
        h.div.class("account-editor").children(
          nameEditor(
            Name.account,
            {
              id: displayNameInputId,
              draft,
              name: profile?.name ?? "",
              disabled: !profile,
              blocked: savingPicture,
            },
            h,
            (message) => interact(Actions.EditName({ message })),
          ),
          !profile && !loading
            ? button(h, {
                variant: "outline",
                size: "sm",
                onPress: interact(Actions.RetryLoad()),
              }).children("Retry loading profile")
            : undefined,
        ),
      ),
    );
  },
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, ProfileEditor, {
    props: { config: null },
  }).pipe(Layer.launch, Effect.runFork);
};

export const view = <Parent>(
  model: typeof People.Model.Type,
  address: string,
  h: HtmlBuilder<Parent>,
  emit: (message: typeof People.Message.Type) => Parent,
) => {
  const host = element.withMessage(h);
  const { self, selfRequest, selfEditor } = model;
  return host([
    h.Class("account-profile"),
    host.Config({
      address,
      profile: self,
      loading: selfRequest !== null,
      draft: selfEditor.draft,
      savingPicture: selfEditor.saving !== null,
      pictureError: selfEditor.error,
    }),
    host.OnInteracted(({ action }) =>
      emit(
        Actions.match(action, {
          EditName: ({ message }) =>
            People.Message.GotNameMessage({ message }),
          RetryLoad: () => People.Message.RequestedSelf(),
          SelectPicture: () => People.Message.SelectedSelfPicture(),
          DeletePicture: () => People.Message.DeletedSelfPicture(),
        }),
      ),
    ),
  ]);
};
