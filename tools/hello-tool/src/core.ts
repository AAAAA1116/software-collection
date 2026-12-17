/* ============================================================
   核心逻辑 —— 面试官真正会看的部分
   把它写成纯函数，方便写测试（旗舰项目必须有测试）
   ============================================================ */

/** 最小可用的占位实现：把输入原样返回，并附一行说明 */
export async function run(input: string): Promise<string> {
  const trimmed = input.trim()

  // 边界：超长输入
  if (trimmed.length > 200_000) {
    throw new Error('输入太长了（超过 20 万字符），先切小一点')
  }

  return `收到 ${trimmed.length} 个字符：\n${trimmed}`
}
