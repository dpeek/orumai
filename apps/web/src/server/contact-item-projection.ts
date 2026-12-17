import {
  companyDomainLimit,
  personAddressLimit,
  personNameLimit,
} from "../people-contract.ts";
import { contactAddresses, contactDomains } from "./people-store.ts";

const maxVersion = Number.MAX_SAFE_INTEGER;
const boundedText = (field: string, limit: number) =>
  `(typeof(${field}) = 'text' AND length(${field}) <= ${limit}
    AND length(CAST(${field} AS BLOB)) <= ${limit * 3} AND instr(${field}, char(0)) = 0)`;
const personId = (field: string) =>
  `(${boundedText(field, 36)} AND length(${field}) = 36
    AND ${field} GLOB '????????-????-????-????-????????????'
    AND length(replace(${field}, '-', '')) = 32
    AND replace(${field}, '-', '') NOT GLOB '*[^0-9a-f]*')`;

// Bound the child sets before aggregating. The wire schema additionally
// validates email syntax and public suffixes using the directory validators.
export const validContactDetails = `(
  ${boundedText("p.name", personNameLimit)} AND p.name = trim(p.name)
  AND ${personId("p.revision")}
  AND (p.photo IS NULL OR ${personId("p.photo")})
  AND (p.avatar_style IS NULL OR (p.kind = 'company'
    AND p.avatar_style IN ('website', 'fit', 'fill')))
  AND NOT EXISTS (
    SELECT 1 FROM person_addresses a WHERE a.person_id = p.id AND (
      p.kind <> 'person' OR a.owner_account_id IS NOT p.directory_owner_id
      OR NOT ${boundedText("a.email", 254)}
      OR a.email <> lower(trim(a.email)) OR a.email NOT GLOB '?*@?*.?*'
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM person_addresses a WHERE a.person_id = p.id
      AND a.owner_account_id = p.directory_owner_id LIMIT 1 OFFSET ${personAddressLimit}
  ) AND NOT EXISTS (
    SELECT 1 FROM company_domains d WHERE d.company_id = p.id AND (
      p.kind <> 'company' OR NOT ${boundedText("d.domain", 253)}
      OR d.domain <> lower(trim(d.domain)) OR d.domain NOT GLOB '?*.?*' OR d.domain GLOB '*.'
      OR typeof(d.position) <> 'integer' OR d.position < 0
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM company_domains d WHERE d.company_id = p.id
    GROUP BY d.position HAVING count(*) > 1
  ) AND NOT EXISTS (
    SELECT 1 FROM company_domains d WHERE d.company_id = p.id LIMIT 1 OFFSET ${companyDomainLimit}
  )
)`;

export const contactDetailsColumn = `CASE WHEN ${validContactDetails} THEN json_object(
  'kind', p.kind, 'revision', p.revision, 'name', p.name,
  'addresses', json(${contactAddresses}), 'domains', json(${contactDomains}),
  'hasPhoto', json(CASE WHEN p.photo IS NULL THEN 'false' ELSE 'true' END),
  'avatarStyle', p.avatar_style
) END`;

const validVersion = (key: string) =>
  `typeof(${key}.version) = 'integer' AND ${key}.version BETWEEN 1 AND ${maxVersion}`;

// Check both copies of each live item and both keys, including tombstones.
// The live source set comes from the directory so legacy IDs and records
// that cannot be published also prevent certification.
export const contactsCoverWorkspace = (workspace: string, account: string) => `(
  EXISTS (SELECT 1 FROM private_contact_workspaces WHERE workspace_id = ${workspace} AND account_id = ${account})
  AND NOT EXISTS (
    SELECT 1 FROM people p
    LEFT JOIN workspace_contact_sources s ON s.workspace_id = ${workspace} AND s.id = p.id
    LEFT JOIN workspace_items i ON i.workspace_id = ${workspace} AND i.id = p.id
    LEFT JOIN main.items a ON a.account_id = ${account} AND a.id = p.id
    WHERE p.directory_owner_id = ${account} AND p.account_id IS NULL AND (
      s.id IS NULL OR i.kind IS NOT 'contact' OR a.kind IS NOT 'contact'
      OR i.title IS NOT s.title OR a.title IS NOT i.title
      OR i.revision IS NOT s.revision OR a.revision IS NOT i.revision
      OR a.created_at IS NOT i.created_at OR a.updated_at IS NOT i.updated_at
      OR typeof(i.created_at) <> 'integer' OR typeof(i.updated_at) <> 'integer'
      OR abs(i.created_at) > ${maxVersion} OR abs(i.updated_at) > ${maxVersion}
      OR NOT ${validContactDetails}
      OR EXISTS (SELECT 1 FROM workspace_item_tags t WHERE t.workspace_id = i.workspace_id AND t.item_id = i.id)
      OR NOT EXISTS (
        SELECT 1 FROM workspace_item_changes k WHERE k.workspace_id = i.workspace_id AND k.id = i.id
          AND k.resource = 'kind' AND k.second_id = 'contact'
      )
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM workspace_items i WHERE i.workspace_id = ${workspace} AND i.kind = 'contact'
      AND NOT EXISTS (SELECT 1 FROM workspace_contact_sources s WHERE s.workspace_id = i.workspace_id AND s.id = i.id)
  ) AND NOT EXISTS (
    SELECT 1 FROM main.items i WHERE i.account_id = ${account} AND i.kind = 'contact'
      AND NOT EXISTS (SELECT 1 FROM workspace_contact_sources s WHERE s.workspace_id = ${workspace} AND s.id = i.id)
  ) AND NOT EXISTS (
    SELECT 1 FROM workspace_item_changes k
    LEFT JOIN workspace_item_changes c ON c.workspace_id = k.workspace_id AND c.id = k.id AND c.resource = 'item' AND c.second_id = ''
    LEFT JOIN main.item_changes ak ON ak.account_id = ${account} AND ak.id = k.id AND ak.resource = 'kind' AND ak.second_id = 'contact'
    LEFT JOIN main.item_changes ac ON ac.account_id = ${account} AND ac.id = k.id AND ac.resource = 'item' AND ac.second_id = ''
    WHERE k.workspace_id = ${workspace} AND k.resource = 'kind' AND k.second_id = 'contact'
      AND (NOT ${personId("k.id")} OR k.id NOT GLOB '????????-????-4???-[89ab]???-????????????'
        OR NOT ${validVersion("k")} OR NOT ${validVersion("c")}
        OR c.version <= k.version OR ak.version IS NOT k.version OR ac.version IS NOT c.version
        OR EXISTS (SELECT 1 FROM workspace_item_changes other WHERE other.workspace_id = k.workspace_id AND other.id = k.id
          AND other.resource = 'kind' AND other.second_id <> 'contact')
        OR EXISTS (SELECT 1 FROM workspace_items i WHERE i.workspace_id = k.workspace_id AND i.id = k.id AND i.kind <> 'contact')
        OR EXISTS (SELECT 1 FROM main.items i WHERE i.account_id = ${account} AND i.id = k.id AND i.kind <> 'contact'))
  ) AND NOT EXISTS (
    SELECT 1 FROM main.item_changes k WHERE k.account_id = ${account}
      AND k.resource = 'kind' AND k.second_id = 'contact'
      AND NOT EXISTS (
        SELECT 1 FROM workspace_item_changes w WHERE w.workspace_id = ${workspace} AND w.id = k.id
          AND w.resource = 'kind' AND w.second_id = 'contact'
      )
  ) AND NOT EXISTS (
    SELECT 1 FROM contact_deletions d WHERE d.directory_owner_id = ${account} AND d.item_created_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM workspace_item_changes k WHERE k.workspace_id = ${workspace} AND k.id = d.id
          AND k.resource = 'kind' AND k.second_id = 'contact'
      )
  )
)`;
