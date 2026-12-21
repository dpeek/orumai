import { Option, Schema } from "effect";
import { ItemSearchMetadata } from "../search-contract.ts";
import { validContactDetails } from "./contact-item-projection.ts";

// Project only the display fields of items already authorized and paged.
// Look up related project names by workspace and item ID together.
export const searchItemMetadataColumn = (workspace: string) => `CASE page.kind
  WHEN 'task' THEN (
    SELECT json_object('kind', 'task', 'status', t.status, 'projectName', project.title)
    FROM workspace_tasks t
    LEFT JOIN workspace_items project ON project.workspace_id = t.workspace_id
      AND project.id = t.project_id AND project.kind = 'project'
    WHERE t.workspace_id = ${workspace} AND t.item_id = page.id
  )
  WHEN 'project' THEN (
    SELECT json_object('kind', 'project', 'description', p.description)
    FROM workspace_task_projects p
    WHERE p.workspace_id = ${workspace} AND p.id = page.id AND p.name = page.title
  )
  WHEN 'file' THEN (
    SELECT json_object('kind', 'file', 'mediaType', f.media_type, 'size', f.size,
      'authored', json(CASE WHEN f.document_key IS NULL THEN 'false' ELSE 'true' END))
    FROM workspace_files f
    WHERE f.workspace_id = ${workspace} AND f.item_id = page.id
  )
  WHEN 'contact' THEN (
    SELECT json_object('kind', 'contact', 'contactKind', p.kind, 'address', CASE p.kind
      WHEN 'company' THEN (
        SELECT domain FROM company_domains WHERE company_id = p.id ORDER BY position LIMIT 1
      )
      ELSE (
        SELECT email FROM person_addresses
        WHERE person_id = p.id AND owner_account_id = s.account_id ORDER BY email LIMIT 1
      ) END)
    FROM workspace_contact_sources s
    JOIN people p ON p.id = s.id
    WHERE s.workspace_id = ${workspace} AND s.id = page.id AND ${validContactDetails}
  )
END AS metadata`;

const decodeMetadata = Schema.decodeUnknownOption(
  Schema.fromJsonString(ItemSearchMetadata),
);

export const searchItemMetadata = (value: string | null) =>
  Option.match(decodeMetadata(value), {
    onSome: (metadata) => ({ metadata }),
    onNone: () => ({}),
  });
