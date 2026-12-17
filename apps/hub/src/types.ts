/** 门户数据模型 —— 与 tools.manifest.json 一一对应 */

export type ToolStatus = 'live' | 'building' | 'planned' | 'archived'

export interface Tool {
  slug: string
  name: string
  summary: string
  status: ToolStatus
  /** 是否上首页（最多 8 个，见 PROJECT_GUIDE §6） */
  featured: boolean
  /** 是否旗舰项目 */
  flagship: boolean
  /** 在线地址，空字符串表示还没上线 */
  url: string
  /** 源码地址 */
  source: string
  /** 解决什么痛点 */
  pain: string
  /** 真实开发耗时（小时），来自耗时台账 */
  hours: number
  stack: string[]
  tags: string[]
  /** 归档原因（status=archived 时必填） */
  archiveReason?: string
  /** 旗舰理由（flagship=true 时必填） */
  flagshipReason?: string
}

export interface Site {
  name: string
  base: string
}

export interface Manifest {
  owner: string
  /** 仓库地址。留空则门户不显示"源码"入口（避免假链接） */
  repo?: string
  /** 已部署的站点列表，用于 check:urls 巡检 */
  sites?: Site[]
  updatedAt: string
  tools: Tool[]
}

export const STATUS_LABEL: Record<ToolStatus, string> = {
  live: '在线可用',
  building: '开发中',
  planned: '已规划',
  archived: '已归档',
}

/** 首页最多展示多少个精选工具 */
export const MAX_FEATURED = 8