-- 发牌助手（dealer，PRD v1.0）建表脚本
-- 与 prisma/schema.prisma 中 Dealer* 模型一一对应；可重复执行
-- 执行：pnpm prisma-db execute --file sql/dealer_tables.sql --schema prisma/schema.prisma
-- 或：npx prisma db execute --file sql/dealer_tables.sql --schema prisma/schema.prisma

CREATE TABLE IF NOT EXISTS `dealer_room` (
  `id` varchar(32) NOT NULL,
  `room_no` varchar(6) NOT NULL COMMENT '6 位数字房号',
  `game_key` varchar(20) NOT NULL DEFAULT 'werewolf',
  `host_client_key` varchar(64) NOT NULL COMMENT '主持人身份键 tk_/dk_',
  `status` varchar(16) NOT NULL DEFAULT 'waiting' COMMENT 'waiting/dealt/settled/closed',
  `board_source` varchar(16) NOT NULL DEFAULT 'builtin' COMMENT 'builtin/local',
  `board_id` varchar(64) DEFAULT NULL,
  `board_snapshot` json NOT NULL COMMENT '当前版型完整快照',
  `current_round_no` int NOT NULL DEFAULT 1,
  `current_round_id` varchar(32) DEFAULT NULL,
  `bet_enabled` tinyint(4) NOT NULL DEFAULT 1,
  `latitude` double DEFAULT NULL COMMENT '房间纬度（附近查找；未授权定位为 NULL）',
  `longitude` double DEFAULT NULL COMMENT '房间经度（附近查找；未授权定位为 NULL）',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `closed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dealer_room_no` (`room_no`),
  KEY `idx_dealer_room_status` (`status`),
  KEY `idx_dealer_room_host` (`host_client_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手房间';

CREATE TABLE IF NOT EXISTS `dealer_member` (
  `id` varchar(32) NOT NULL,
  `room_id` varchar(32) NOT NULL,
  `client_key` varchar(64) NOT NULL COMMENT '成员身份键 tk_/dk_',
  `role` varchar(8) NOT NULL DEFAULT 'player' COMMENT 'host/player',
  `seat_no` int DEFAULT NULL COMMENT '座位号 1-18；主持人/候补为 NULL',
  `name` varchar(32) NOT NULL DEFAULT '星河旅人',
  `avatar_url` varchar(255) NOT NULL DEFAULT '',
  `is_online` tinyint(4) NOT NULL DEFAULT 1,
  `joined_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `left_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dealer_member_room_client` (`room_id`, `client_key`),
  UNIQUE KEY `uk_dealer_member_room_seat` (`room_id`, `seat_no`),
  KEY `idx_dealer_member_client` (`client_key`),
  KEY `idx_dealer_member_room` (`room_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手房间成员';

CREATE TABLE IF NOT EXISTS `dealer_round` (
  `id` varchar(32) NOT NULL,
  `room_id` varchar(32) NOT NULL,
  `round_no` int NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'waiting' COMMENT 'waiting/dealt/settled/voided',
  `board_snapshot` json DEFAULT NULL COMMENT '派发时冻结的版型快照',
  `winning_camp` varchar(16) DEFAULT NULL COMMENT 'wolf/good/other',
  `dealt_at` datetime DEFAULT NULL,
  `finished_at` datetime DEFAULT NULL,
  `settled_by_client_key` varchar(64) DEFAULT NULL,
  `extra` json DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dealer_round_room_no` (`room_id`, `round_no`),
  KEY `idx_dealer_round_room` (`room_id`),
  KEY `idx_dealer_round_status` (`status`, `finished_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手轮次';

CREATE TABLE IF NOT EXISTS `dealer_assignment` (
  `id` varchar(32) NOT NULL,
  `round_id` varchar(32) NOT NULL,
  `room_id` varchar(32) NOT NULL,
  `seat_no` int NOT NULL,
  `member_id` varchar(32) NOT NULL,
  `client_key` varchar(64) NOT NULL,
  `role_key` varchar(48) NOT NULL,
  `role_name` varchar(32) NOT NULL,
  `camp` varchar(16) NOT NULL,
  `category` varchar(16) NOT NULL,
  `skill_desc` varchar(255) DEFAULT NULL,
  `icon` varchar(16) DEFAULT NULL,
  `is_custom` tinyint(4) NOT NULL DEFAULT 0,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dealer_assign_round_seat` (`round_id`, `seat_no`),
  UNIQUE KEY `uk_dealer_assign_round_member` (`round_id`, `member_id`),
  KEY `idx_dealer_assign_round` (`round_id`),
  KEY `idx_dealer_assign_room` (`room_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手身份分配';

CREATE TABLE IF NOT EXISTS `dealer_bet` (
  `id` varchar(32) NOT NULL,
  `room_id` varchar(32) NOT NULL,
  `round_id` varchar(32) NOT NULL,
  `member_id` varchar(32) NOT NULL,
  `client_key` varchar(64) NOT NULL,
  `seat_no` int NOT NULL,
  `tier` int NOT NULL,
  `stake` int NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending' COMMENT 'pending/won/lost/refunded/withdrawn',
  `payout` int NOT NULL DEFAULT 0,
  `net` int NOT NULL DEFAULT 0,
  `bet_day` varchar(8) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `settled_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dealer_bet_round_member` (`round_id`, `member_id`),
  KEY `idx_dealer_bet_room` (`room_id`),
  KEY `idx_dealer_bet_client_day` (`client_key`, `bet_day`),
  KEY `idx_dealer_bet_day` (`bet_day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手星光投注';

CREATE TABLE IF NOT EXISTS `dealer_score_ledger` (
  `id` varchar(32) NOT NULL,
  `room_id` varchar(32) NOT NULL,
  `round_id` varchar(32) NOT NULL,
  `member_id` varchar(32) NOT NULL,
  `client_key` varchar(64) NOT NULL,
  `kind` varchar(20) NOT NULL COMMENT 'camp_win/camp_lose/bet_win/bet_lose/bet_refund',
  `delta` int NOT NULL DEFAULT 0,
  `expected` int DEFAULT NULL,
  `meta` json DEFAULT NULL,
  `day` varchar(8) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dealer_ledger_round_member_kind` (`round_id`, `member_id`, `kind`),
  KEY `idx_dealer_ledger_client_day` (`client_key`, `day`),
  KEY `idx_dealer_ledger_round` (`round_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手结算明细';

CREATE TABLE IF NOT EXISTS `dealer_board` (
  `id` varchar(32) NOT NULL,
  `game_key` varchar(20) NOT NULL DEFAULT 'werewolf',
  `name` varchar(40) NOT NULL,
  `player_count` int NOT NULL,
  `roles_json` json NOT NULL,
  `rule_doc_id` varchar(32) DEFAULT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'published' COMMENT 'draft/published/offline/deleted',
  `sort_weight` int NOT NULL DEFAULT 0,
  `version` int NOT NULL DEFAULT 1,
  `created_by` varchar(64) NOT NULL DEFAULT 'system',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_dealer_board_game_status` (`game_key`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手内置版型';

CREATE TABLE IF NOT EXISTS `dealer_role` (
  `id` varchar(32) NOT NULL,
  `game_key` varchar(20) NOT NULL DEFAULT 'werewolf',
  `role_key` varchar(48) NOT NULL,
  `name` varchar(32) NOT NULL,
  `category` varchar(16) NOT NULL COMMENT 'divine/wolf/villager/other',
  `camp` varchar(16) NOT NULL COMMENT 'wolf/good/other',
  `skill_desc` varchar(255) NOT NULL DEFAULT '',
  `icon` varchar(16) NOT NULL DEFAULT '🎭',
  `status` varchar(16) NOT NULL DEFAULT 'online' COMMENT 'online/offline',
  `sort_weight` int NOT NULL DEFAULT 0,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dealer_role_game_key` (`game_key`, `role_key`),
  KEY `idx_dealer_role_game_category` (`game_key`, `category`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手内置身份库';

CREATE TABLE IF NOT EXISTS `dealer_rule_doc` (
  `id` varchar(32) NOT NULL,
  `game_key` varchar(20) NOT NULL DEFAULT 'werewolf',
  `title` varchar(80) NOT NULL,
  `category` varchar(20) NOT NULL COMMENT 'beginner/host/role/board',
  `summary` varchar(160) NOT NULL DEFAULT '',
  `content_md` text NOT NULL,
  `pinned` tinyint(4) NOT NULL DEFAULT 0,
  `status` varchar(16) NOT NULL DEFAULT 'published' COMMENT 'draft/published/offline',
  `sort_weight` int NOT NULL DEFAULT 0,
  `published_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_dealer_rule_game_status` (`game_key`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手规则文档';

CREATE TABLE IF NOT EXISTS `dealer_config` (
  `key` varchar(64) NOT NULL,
  `value` json NOT NULL,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发牌助手全局配置';
