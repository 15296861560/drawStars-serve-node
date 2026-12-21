-- ============================================================
-- 答卷明细（管理端页面）菜单种子 —— 幂等可重放
-- 与前端 src/router/homePages/assessment.ts 的 /home/assessment/responses 路由一一对应。
-- 页面权限码 survey:response:list 同时承担：
--   1) 前端菜单可见性；
--   2) 后端 PermissionsGuard 放行
--      GET /survey/:id/statistics/responses
--      GET /survey/:id/statistics/responses/:responseId
-- super_admin 代码直通不受限；admin（运营）角色由底部绑定授予；user/advanced 不绑。
-- ============================================================

SET @asmt_dir = (SELECT id FROM sys_menu WHERE parent_id = 2 AND name = '心智测评中心' LIMIT 1);

-- t2 页面：答卷明细（挂「心智测评中心」目录下，排在数据看板之后 sort=6）
INSERT INTO sys_menu (parent_id, name, type, path, component, permission, icon, client, is_tab, sort, visible, status)
SELECT @asmt_dir, '答卷明细', 2, '/home/assessment/responses', NULL, 'survey:response:list', NULL, 'pc', 0, 6, 1, 1 FROM DUAL
WHERE @asmt_dir IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM (SELECT 1 FROM sys_menu WHERE parent_id = @asmt_dir AND name = '答卷明细') t);

-- 绑定 admin（运营）角色（幂等；t2 页面行自身携带 list 权限码，无需额外按钮行）
INSERT IGNORE INTO sys_role_menu (role_id, menu_id)
SELECT r.id, m.id
FROM sys_role r
JOIN sys_menu m ON m.parent_id = @asmt_dir AND m.name = '答卷明细'
WHERE r.code = 'admin'
  AND @asmt_dir IS NOT NULL;
