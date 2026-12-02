import type { FieldKey } from './types'

/** 口岸单一窗口导入清单模板 */
export interface PortTemplate {
  id: string
  /** 模板名称，如「上海口岸」 */
  name: string
  /** 模板列头（与单窗导入 Excel 第一行一致） */
  columns: string[]
  /** 列头 → 标准字段；'seq' 表示自动序号，null 表示留空待填 */
  mapping: Record<string, FieldKey | 'seq' | null>
  builtin: boolean
}

const CUSTOM_KEY = 'port-templates-v1'

/** 内置参考模板（以各地单一窗口常见清单版式整理，建议以上传官方模板校准） */
export const BUILTIN_TEMPLATES: PortTemplate[] = [
  {
    id: 'general',
    name: '通用·船员名单（标准版）',
    columns: ['序号', '姓名', '拼音', '性别', '国籍', '出生日期', '证件类型', '证件号码', '职务', '证件有效期至'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      拼音: 'nameEn',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      证件有效期至: 'expiryDate',
    },
    builtin: true,
  },
  {
    id: 'shanghai',
    name: '上海口岸',
    columns: ['序号', '姓名', '性别', '出生日期', '国籍/地区', '证件类型', '证件号码', '职务', '签发日期', '有效期至', '签发机关'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      出生日期: 'birthDate',
      '国籍/地区': 'nationality',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      签发日期: 'issueDate',
      有效期至: 'expiryDate',
      签发机关: 'issuingAuthority',
    },
    builtin: true,
  },
  {
    id: 'ningbo',
    name: '宁波舟山口岸',
    columns: ['序号', '姓名', '英文姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '在船职务', '证件有效期'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      英文姓名: 'nameEn',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      在船职务: 'rank',
      证件有效期: 'expiryDate',
    },
    builtin: true,
  },
  {
    id: 'guangzhou',
    name: '广州口岸',
    columns: ['序号', '姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '职务', '有效期至', '出生地'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      有效期至: 'expiryDate',
      出生地: 'birthPlace',
    },
    builtin: true,
  },
  {
    id: 'shenzhen',
    name: '深圳口岸（参照广东版式）',
    columns: ['序号', '姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '职务', '有效期至', '出生地'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      有效期至: 'expiryDate',
      出生地: 'birthPlace',
    },
    builtin: true,
  },
  {
    id: 'zhanjiang',
    name: '湛江口岸（参照广东版式）',
    columns: ['序号', '姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '职务', '有效期至', '出生地'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      有效期至: 'expiryDate',
      出生地: 'birthPlace',
    },
    builtin: true,
  },
  {
    id: 'qingdao',
    name: '青岛口岸',
    columns: ['序号', '姓名', '性别', '出生日期', '国籍', '证件类型', '证件号码', '职务', '签发机关', '有效期至'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      出生日期: 'birthDate',
      国籍: 'nationality',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      签发机关: 'issuingAuthority',
      有效期至: 'expiryDate',
    },
    builtin: true,
  },
  {
    id: 'yantai',
    name: '烟台口岸（参照山东版式）',
    columns: ['序号', '姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '职务', '有效期至', '签发机关'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      有效期至: 'expiryDate',
      签发机关: 'issuingAuthority',
    },
    builtin: true,
  },
  {
    id: 'tianjin',
    name: '天津口岸',
    columns: ['序号', '姓名', '性别', '出生日期', '国籍', '证件类型', '证件号码', '职务', '签发日期', '有效期至', '出生地'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      出生日期: 'birthDate',
      国籍: 'nationality',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      签发日期: 'issueDate',
      有效期至: 'expiryDate',
      出生地: 'birthPlace',
    },
    builtin: true,
  },
  {
    id: 'dalian',
    name: '大连口岸',
    columns: ['序号', '姓名', '拼音', '性别', '出生日期', '国籍', '证件类型', '证件号码', '职务', '有效期至'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      拼音: 'nameEn',
      性别: 'gender',
      出生日期: 'birthDate',
      国籍: 'nationality',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      有效期至: 'expiryDate',
    },
    builtin: true,
  },
  {
    id: 'xiamen',
    name: '厦门口岸',
    columns: ['序号', '姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '船上职务', '有效期至', '出生地'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      船上职务: 'rank',
      有效期至: 'expiryDate',
      出生地: 'birthPlace',
    },
    builtin: true,
  },
  {
    id: 'quanzhou',
    name: '泉州口岸（参照福建版式）',
    columns: ['序号', '姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '船上职务', '有效期至', '出生地'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      船上职务: 'rank',
      有效期至: 'expiryDate',
      出生地: 'birthPlace',
    },
    builtin: true,
  },
  {
    id: 'lianyungang',
    name: '连云港口岸（参照江苏版式）',
    columns: ['序号', '姓名', '英文姓名', '性别', '国籍', '出生日期', '证件类型', '证件号码', '在船职务', '有效期至'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      英文姓名: 'nameEn',
      性别: 'gender',
      国籍: 'nationality',
      出生日期: 'birthDate',
      证件类型: 'docType',
      证件号码: 'docNumber',
      在船职务: 'rank',
      有效期至: 'expiryDate',
    },
    builtin: true,
  },
  {
    id: 'haikou',
    name: '海口口岸',
    columns: ['序号', '姓名', '性别', '出生日期', '国籍', '证件类型', '证件号码', '职务', '有效期至'],
    mapping: {
      序号: 'seq',
      姓名: 'name',
      性别: 'gender',
      出生日期: 'birthDate',
      国籍: 'nationality',
      证件类型: 'docType',
      证件号码: 'docNumber',
      职务: 'rank',
      有效期至: 'expiryDate',
    },
    builtin: true,
  },
]

export function loadCustomTemplates(): PortTemplate[] {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY)
    return raw ? (JSON.parse(raw) as PortTemplate[]) : []
  } catch {
    return []
  }
}

export function saveCustomTemplate(t: Omit<PortTemplate, 'id' | 'builtin'>): PortTemplate {
  const list = loadCustomTemplates()
  const tpl: PortTemplate = {
    ...t,
    id: `custom_${Date.now().toString(36)}`,
    builtin: false,
  }
  localStorage.setItem(CUSTOM_KEY, JSON.stringify([...list, tpl]))
  return tpl
}

export function deleteCustomTemplate(id: string) {
  localStorage.setItem(CUSTOM_KEY, JSON.stringify(loadCustomTemplates().filter((t) => t.id !== id)))
}

/* ---------- 列头别名：Excel 导入 / 比对时自动识别列含义 ---------- */

export const HEADER_ALIASES: Record<FieldKey, string[]> = {
  name: ['姓名', '中文姓名', '船员姓名', 'name', 'full name', 'surname'],
  nameEn: ['拼音', '英文姓名', '姓名拼音', '拼音姓名', 'english name', 'name in pinyin'],
  gender: ['性别', 'sex', 'gender'],
  birthDate: ['出生日期', '出生年月日', '生日', 'date of birth', 'birth date', 'dob'],
  nationality: ['国籍', '国籍地区', 'nationality', 'country'],
  docType: ['证件类型', '证件种类', 'document type', 'doc type'],
  docNumber: [
    '证件号码', '证件号', '护照号码', '护照号', '海员证号码', '海员证号',
    '证书编号', '证书号码', 'document no', 'passport no', 'seaman book no', 'doc number',
  ],
  rank: ['职务', '拟任职务', '船上职务', '在船职务', '申请职务', 'rank', 'position', 'capacity'],
  issueDate: ['签发日期', 'issue date', 'date of issue'],
  expiryDate: ['有效期至', '有效期', '证件有效期', '证件有效期至', '到期日期', 'expiry date', 'date of expiry', 'valid until'],
  issuingAuthority: ['签发机关', '签发机构', '签发单位', 'issuing authority', 'authority'],
  birthPlace: ['出生地', '出生地点', 'place of birth', 'birth place'],
}

/** 归一化列头便于匹配：去空格、括号注释、冒号，转小写 */
export function normalizeHeader(h: string): string {
  return h
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s:：*＊]/g, '')
    .toLowerCase()
}

/** 根据列头猜测标准字段 */
export function guessField(header: string): FieldKey | 'seq' | null {
  const n = normalizeHeader(header)
  if (!n) return null
  if (['序号', 'no', 'no.', 'number', 'seq'].includes(n)) return 'seq'
  for (const key of Object.keys(HEADER_ALIASES) as FieldKey[]) {
    for (const alias of HEADER_ALIASES[key]) {
      if (n === normalizeHeader(alias) || n.includes(normalizeHeader(alias))) return key
    }
  }
  return null
}
