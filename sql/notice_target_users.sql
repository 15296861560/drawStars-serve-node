-- 通知管理：支持按指定用户发送通知（NULL 表示发送给全部用户）
ALTER TABLE `notice`
  ADD COLUMN `target_user_ids` longtext NULL COMMENT '指定接收用户ID(JSON数组)，为空表示全部用户' AFTER `channels`;
