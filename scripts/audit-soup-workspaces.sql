WITH
  catalog AS (
    SELECT account_id, id, kind FROM items
    UNION
    SELECT account_id, item_id, 'task' FROM tasks
    UNION
    SELECT account_id, item_id, 'file' FROM files
    UNION
    SELECT account_id, id, 'project' FROM task_projects
    UNION
    SELECT account_id, id, 'tag' FROM tags
    UNION
    SELECT owner_id, id, 'link' FROM links
    UNION
    SELECT account_id, item_id, 'view' FROM saved_views
    UNION
    SELECT account_id, item_id, 'mail-conversation' FROM mail_conversations
    UNION
    SELECT directory_owner_id, id, 'contact' FROM people
    WHERE directory_owner_id IS NOT NULL AND account_id IS NULL AND kind IN ('person','company')
  ),
  cleanup_keys AS (
    SELECT account_id, key FROM account_object_writes WHERE bucket='file'
    UNION ALL SELECT account_id, key FROM account_deletion_objects WHERE bucket='file'
  ),
  mail_pairs AS (
    SELECT r.*, CASE WHEN a.kind = 'mail-conversation' THEN a.id ELSE b.id END AS mail_id,
      CASE WHEN a.kind = 'mail-conversation' THEN b.kind ELSE a.kind END AS neighbour_kind,
      CASE WHEN a.kind = 'mail-conversation' THEN b.id ELSE a.id END AS neighbour_id
    FROM item_relations r
    LEFT JOIN items a ON a.account_id = r.account_id AND a.id = r.first_id
    LEFT JOIN items b ON b.account_id = r.account_id AND b.id = r.second_id
    WHERE a.kind = 'mail-conversation' OR b.kind = 'mail-conversation'
  ),
  expected_keys(account_id, resource, id, second_id) AS (
    SELECT i.account_id, 'item', i.id, '' FROM items i
    LEFT JOIN saved_views v ON v.account_id=i.account_id AND v.item_id=i.id
    WHERE i.kind <> 'mail-conversation' AND v.deleted_receipt IS NULL
    UNION ALL
    SELECT r.account_id, 'related', r.first_id, r.second_id FROM item_relations r
    JOIN items a ON a.account_id=r.account_id AND a.id=r.first_id
    JOIN items b ON b.account_id=r.account_id AND b.id=r.second_id
    LEFT JOIN saved_views va ON va.account_id=r.account_id AND va.item_id=a.id
    LEFT JOIN saved_views vb ON vb.account_id=r.account_id AND vb.item_id=b.id
    WHERE a.kind <> 'mail-conversation' AND b.kind <> 'mail-conversation'
      AND va.deleted_receipt IS NULL AND vb.deleted_receipt IS NULL
    UNION ALL
    SELECT account_id, kind, source_id, target_id FROM item_edges
  )
SELECT
  (SELECT count(*) FROM accounts a WHERE NOT EXISTS (
    SELECT 1 FROM account_initial_workspaces m WHERE m.account_id=a.id
  )) AS missingMappings,
  (SELECT count(*) FROM (
    SELECT account_id FROM account_initial_workspaces GROUP BY account_id HAVING count(*) > 1
    UNION ALL
    SELECT workspace_id FROM account_initial_workspaces GROUP BY workspace_id HAVING count(*) > 1
  )) AS duplicateMappings,
  (SELECT count(*) FROM account_initial_workspaces m
    LEFT JOIN accounts a ON a.id=m.account_id
    LEFT JOIN teams w ON w.id=m.workspace_id
    WHERE a.id IS NULL OR w.id IS NULL OR w.owner_id IS NOT m.account_id
      OR EXISTS (SELECT 1 FROM team_memberships r WHERE r.team_id=m.workspace_id)
  ) AS invalidMappings,
  (SELECT count(*) FROM workspace_items) AS populatedWorkspaceItems,
  (SELECT count(*) FROM (
    SELECT c.account_id, c.id FROM catalog c GROUP BY c.account_id, c.id HAVING count(*) > 1
    UNION ALL
    SELECT m.workspace_id, c.id FROM catalog c
    JOIN account_initial_workspaces m ON m.account_id=c.account_id
    GROUP BY m.workspace_id, c.id HAVING count(DISTINCT c.account_id) > 1
  )) AS collidingItemIds,
  (SELECT count(*) FROM (
    SELECT m.workspace_id, t.name_key FROM tags t JOIN account_initial_workspaces m ON m.account_id=t.account_id
    GROUP BY m.workspace_id, t.name_key HAVING count(*) > 1
  )) AS collidingTagNames,
  (SELECT count(*) FROM tasks t JOIN task_projects p ON p.id=t.project_id
    WHERE p.account_id IS NOT t.account_id) AS crossAccountTaskProjects,
  (SELECT count(*) FROM item_edges e
    LEFT JOIN items a ON a.account_id=e.account_id AND a.id=e.source_id
    LEFT JOIN items b ON b.account_id=e.account_id AND b.id=e.target_id
    WHERE a.kind IS NOT 'task' OR b.kind IS NOT 'task'
  ) AS invalidDependencyEndpoints,
  (SELECT count(*) FROM mail_pairs r WHERE r.first_id >= r.second_id
    OR NOT EXISTS (SELECT 1 FROM catalog i WHERE i.account_id = r.account_id AND i.id = r.neighbour_id
      AND i.kind = r.neighbour_kind AND i.kind IN ('task','file','project','view','tag','link','contact'))
    OR NOT EXISTS (
      SELECT 1 FROM account_initial_workspaces w JOIN teams t ON t.id = w.workspace_id
      WHERE w.account_id = r.account_id AND t.owner_id = r.account_id
        AND NOT EXISTS (SELECT 1 FROM team_memberships m WHERE m.team_id = w.workspace_id)
    )
    OR NOT EXISTS (
      SELECT 1 FROM mail_conversations c JOIN mailboxes b ON b.id = c.mailbox_id
        AND b.owner_account_id = c.account_id
      JOIN mail_index_messages m ON m.mailbox_id = c.mailbox_id AND m.thread_id = c.thread_id
      WHERE c.account_id = r.account_id AND c.item_id = r.mail_id
        AND (m.deleted = 0 OR m.deleted_at IS NOT NULL)
    )
  ) AS unsupportedMailboxEdges,
  (SELECT count(*) FROM items i WHERE i.kind NOT IN (
    'task','file','project','view','tag','link','contact','mail-conversation'
  ) OR CASE i.kind
    WHEN 'task' THEN NOT EXISTS (SELECT 1 FROM tasks t WHERE t.account_id=i.account_id AND t.item_id=i.id)
    WHEN 'file' THEN NOT EXISTS (SELECT 1 FROM files f WHERE f.account_id=i.account_id AND f.item_id=i.id)
    WHEN 'project' THEN NOT EXISTS (SELECT 1 FROM task_projects p WHERE p.account_id=i.account_id AND p.id=i.id)
    WHEN 'view' THEN NOT EXISTS (SELECT 1 FROM saved_views v WHERE v.account_id=i.account_id AND v.item_id=i.id)
    WHEN 'tag' THEN NOT EXISTS (SELECT 1 FROM tags t WHERE t.account_id=i.account_id AND t.id=i.id)
    WHEN 'link' THEN NOT EXISTS (SELECT 1 FROM links l WHERE l.owner_id=i.account_id AND l.id=i.id)
    WHEN 'contact' THEN NOT EXISTS (
      SELECT 1 FROM people p WHERE p.directory_owner_id=i.account_id AND p.id=i.id
        AND p.account_id IS NULL AND p.kind IN ('person','company')
    )
    WHEN 'mail-conversation' THEN NOT EXISTS (
      SELECT 1 FROM mail_conversations c WHERE c.account_id=i.account_id AND c.item_id=i.id
    )
    ELSE 0 END
  ) AS orphanItems,
  (SELECT count(*) FROM expected_keys k WHERE NOT EXISTS (
    SELECT 1 FROM item_changes c WHERE c.account_id=k.account_id AND c.resource=k.resource
      AND c.id=k.id AND c.second_id=k.second_id
  )) AS missingChangeKeys,
  (SELECT count(*) FROM item_changes c WHERE
    typeof(c.version) <> 'integer' OR c.version NOT BETWEEN 1 AND 9007199254740991 OR c.id = ''
    OR EXISTS (
      SELECT 1 FROM items i WHERE i.account_id = c.account_id AND i.kind = 'mail-conversation'
        AND (i.id = c.id OR (c.resource IN ('related','dependency') AND i.id = c.second_id))
    )
    OR (c.resource IN ('related','dependency') AND (
      NOT EXISTS (SELECT 1 FROM item_changes i WHERE i.account_id = c.account_id AND i.resource = 'item' AND i.id = c.id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = c.account_id AND i.id = c.id AND i.kind = 'view')
      OR NOT EXISTS (SELECT 1 FROM item_changes i WHERE i.account_id = c.account_id AND i.resource = 'item' AND i.id = c.second_id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = c.account_id AND i.id = c.second_id AND i.kind = 'view')
    ))
    OR CASE c.resource
      WHEN 'item' THEN c.second_id <> ''
      WHEN 'tag' THEN c.second_id <> ''
      WHEN 'related' THEN c.second_id = '' OR c.id >= c.second_id
      WHEN 'dependency' THEN c.second_id = '' OR c.id = c.second_id
      WHEN 'kind' THEN c.second_id <> 'contact'
      ELSE 1 END
  ) AS invalidChangeKeys,
  (SELECT count(*) FROM (
    SELECT account_id, version FROM item_changes GROUP BY account_id, version HAVING count(*) > 1
    UNION ALL
    SELECT m.workspace_id, c.version FROM item_changes c
    JOIN account_initial_workspaces m ON m.account_id=c.account_id
    GROUP BY m.workspace_id, c.version HAVING count(DISTINCT c.account_id) > 1
  )) AS duplicateChangeVersions,
  (SELECT count(*) FROM (
    SELECT version, projected_version FROM task_changes
    UNION ALL SELECT version, projected_version FROM file_changes
  ) WHERE typeof(version) <> 'integer' OR version NOT BETWEEN 0 AND 9007199254740991
    OR typeof(projected_version) <> 'integer' OR projected_version NOT BETWEEN 0 AND version
  ) AS invalidReplicaCounters,
  (SELECT count(*) FROM files f
    LEFT JOIN file_objects o ON o.key=f.document_key
    WHERE f.document_key IS NOT NULL AND (
      o.account_id IS NOT f.account_id OR o.item_id IS NOT f.item_id
      OR o.kind IS NOT 'body' OR o.state IS NOT 'live' OR o.expires_at IS NOT NULL
    )
  ) AS invalidDocumentObjects,
  (SELECT count(*) FROM file_objects o WHERE
    CASE o.kind
      WHEN 'body' THEN substr(o.key, 1, length('documents/' || o.account_id || '/' || o.item_id || '/'))
        <> 'documents/' || o.account_id || '/' || o.item_id || '/'
      WHEN 'image' THEN substr(o.key, 1, length('document-images/' || o.account_id || '/' || o.item_id || '/'))
        <> 'document-images/' || o.account_id || '/' || o.item_id || '/'
      WHEN 'project-chat-image' THEN substr(o.key, 1, length('project-chat/' || o.account_id || '/' || o.item_id || '/'))
        <> 'project-chat/' || o.account_id || '/' || o.item_id || '/'
      WHEN 'upload' THEN o.key <> o.account_id || '/' || o.item_id
      ELSE 1 END
    OR o.state NOT IN ('pending','staged','live','removed')
    OR (o.state='live' AND o.expires_at IS NULL AND CASE o.kind
      WHEN 'body' THEN NOT EXISTS (SELECT 1 FROM files f WHERE f.document_key=o.key)
      WHEN 'image' THEN NOT EXISTS (
        SELECT 1 FROM files f WHERE f.account_id=o.account_id AND f.item_id=o.item_id AND f.document_key IS NOT NULL
      )
      WHEN 'project-chat-image' THEN NOT EXISTS (
        SELECT 1 FROM project_chat_images i WHERE i.object_key=o.key AND i.project_id=o.item_id
      )
      ELSE 0 END)
  ) AS invalidFileObjects,
  (SELECT count(*) FROM project_chat_images i
    JOIN task_projects p ON p.id=i.project_id JOIN file_objects o ON o.key=i.object_key
    WHERE o.account_id IS NOT p.account_id OR o.item_id IS NOT p.id OR o.kind <> 'project-chat-image'
      OR (i.position IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM project_chat_turns t WHERE t.project_id=i.project_id AND t.request_id=i.request_id
      ))
  ) AS invalidProjectChatImages,
  (SELECT count(*) FROM account_object_writes w WHERE w.bucket='file'
    AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id=w.account_id)
    AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.account_id=w.account_id)
  ) AS orphanObjectWrites,
  (SELECT count(*) FROM cleanup_keys c WHERE NOT EXISTS (
    SELECT 1 FROM (
      SELECT '' AS root UNION ALL SELECT 'documents/' UNION ALL SELECT 'document-images/'
      UNION ALL SELECT 'task-attachments/' UNION ALL SELECT 'project-chat/'
    ) WHERE substr(c.key, 1, length(root || c.account_id || '/')) = root || c.account_id || '/'
  )) AS invalidCleanupObjectKeys,
  (SELECT count(*) FROM (
    SELECT key FROM (
      SELECT coalesce(document_key, account_id || '/' || item_id) AS key FROM files
      UNION ALL SELECT 'task-attachments/' || account_id || '/' || task_id || '/' || coalesce(object_id,id)
        FROM task_attachments WHERE state='ready'
      UNION ALL SELECT 'task-attachments/' || account_id || '/' || task_id || '/' || object_id
        FROM task_attachment_drafts WHERE state='staged'
    ) GROUP BY key HAVING count(*) > 1
  )) AS collidingObjectKeys;
