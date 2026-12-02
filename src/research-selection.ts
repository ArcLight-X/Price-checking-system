import type { CommentConversation } from './conversation.ts';

export const MIN_RESEARCH_VIDEO_PLAY = 5000;

export function hasEnoughPlays(video: { play: number }): boolean {
  return video.play >= MIN_RESEARCH_VIDEO_PLAY;
}

function normalizeProductName(value: string): string {
  return value.toLowerCase().replace(/[\s\-_+·.,，。/\\()[\]（）]/g, '');
}

const ACCESSORY_WORDS = [
  '充电器', '充电头', '手机壳', '保护壳', '钢化膜', '贴膜',
  '数据线', '充电线', '支架', '镜头膜', '挂绳', '配件',
];

const VARIANT_SUFFIXES = ['promax', 'pm', 'pro', 'plus', 'air', 'mini', 'ultra', 'max'];

/** 排除配件、其他版本和后继型号，只保留用户输入的目标商品。 */
export function matchesRequestedProduct(title: string, product: string): boolean {
  const normalizedProduct = normalizeProductName(product);
  const normalizedTitle = normalizeProductName(title);
  const position = normalizedTitle.indexOf(normalizedProduct);
  if (position < 0) return false;

  const productIsAccessory = ACCESSORY_WORDS.some((word) => normalizedProduct.includes(word));
  const titleIsAccessory = ACCESSORY_WORDS.some((word) => normalizedTitle.includes(word));
  if (!productIsAccessory && titleIsAccessory) return false;

  let suffix = normalizedTitle.slice(position + normalizedProduct.length);
  // 模型偶尔会重复目标商品或型号，例如“iPhone 17 iPhone 17 Pro Max”“iPhone 17 17pm”。
  if (suffix.startsWith(normalizedProduct)) suffix = suffix.slice(normalizedProduct.length);
  const trailingModel = normalizedProduct.match(/\d+[a-z]*$/)?.[0];
  if (trailingModel && suffix.startsWith(trailingModel)) suffix = suffix.slice(trailingModel.length);
  if (/^[2-9](?!\d|gb|tb|寸|英寸)/.test(suffix)) return false;
  return !VARIANT_SUFFIXES.some((variant) => suffix.startsWith(variant));
}

const EXPLICIT_AMOUNT_PATTERNS = [
  /[¥￥]\s*\d{2,7}(?:\.\d{1,2})?/i,
  /\d{2,7}(?:\.\d{1,2})?\s*(?:元|块|rmb)/i,
  /(?:最低|到手|入手|成交|售价|下单|买了|券后|补贴后|好价|价格|价)[^\d]{0,8}\d{2,7}(?:\.\d{1,2})?(?:多|左右)?/i,
  /\d{3,7}(?:\.\d{1,2})?(?:多|左右)?[^\d]{0,8}(?:拿下|下单|下.{0,3}单|到手|入手|成交|买(?:的|了)?|没买|好价|这个价|券|减)/i,
  /(?:最低|到手|入手|成交|售价|下单|买了|券后|补贴后|好价|价格|价)[^\d一二两三四五六七八九十]{0,8}(?:\d+(?:\.\d+)?\s*[千kK]|[一二两三四五六七八九十]\s*千)(?:多|左右)?/i,
  /(?:\d+(?:\.\d+)?\s*[千kK]|[一二两三四五六七八九十]\s*千)(?:多|左右)?[^\d一二两三四五六七八九十]{0,8}(?:拿下|下单|到手|入手|成交|买(?:的|了)?|没买|好价|价格|这个价|券|补贴)/i,
];

const PURCHASE_PLAN_PATTERN = /(?:价格|价位|券|补贴|优惠|会员|运费|定金|平台|店|专营店|零点|0点|车|淘宝|京东|拼多多|抖音)/i;

/** 追问/价格线索词：用于判断是否值得发额外请求展开楼中楼。 */
const SUB_EXPAND_SIGNAL_PATTERN =
  /(?:价格|价位|好价|低价|到手|入手|拿下|成交|下单|买了|多少钱|几钱|怎么买|哪买|哪里买|求车|上车|链接|口令|蹲|同问|求问|求分享|国补|百亿|券|补贴|优惠|会员|运费|定金|平台|店|淘宝|京东|拼多多|抖音|双十一|618|[¥￥]|\d{3,6})/i;

/**
 * 判断一条一级评论（及其随附预览回复）是否值得发额外请求展开完整楼中楼。
 * 纯灌水/无关评论跳过展开，可大幅减少 B 站限速等待时间。
 */
export function shouldExpandSubComments(
  rootContent: string,
  previewContents: readonly string[] = [],
): boolean {
  const combined = [rootContent, ...previewContents].join('\n');
  if (EXPLICIT_AMOUNT_PATTERNS.some((pattern) => pattern.test(combined))) return true;
  return SUB_EXPAND_SIGNAL_PATTERN.test(combined);
}

function normalize(value: string): string {
  return normalizeProductName(value);
}

/** 优先选择含价格信号和目标商品型号的对话，减少无效模型调用。 */
export function selectResearchConversations(
  conversations: CommentConversation[],
  product: string,
  limit: number,
  context: { videoTitle?: string } = {},
): CommentConversation[] {
  const productNormalized = normalize(product);
  const productParts = product.toLowerCase().match(/[a-z]+|\d+[a-z]*|[\u4e00-\u9fff]{2,}/g) ?? [];
  const normalizedTitle = normalize(context.videoTitle ?? '');
  const titleMatchesProduct = productNormalized.length >= 2 && normalizedTitle.includes(productNormalized);

  return conversations
    .map((conversation) => {
      const text = conversation.messages.map((message) => message.content).join('\n');
      const normalizedText = normalize(text);
      const hasExplicitAmount = EXPLICIT_AMOUNT_PATTERNS.some((pattern) => pattern.test(text));
      const hasPurchasePlan = PURCHASE_PLAN_PATTERN.test(text);
      const exactProduct = productNormalized.length >= 2 && normalizedText.includes(productNormalized);
      const matchedParts = productParts.filter((part) => normalize(part).length >= 2 && normalizedText.includes(normalize(part))).length;
      const rootLikes = conversation.messages[0]?.likeCount ?? 0;
      // 目标商品视频中的评论经常只写“3399”“某东国补”，不会重复完整商品名。
      // 仅在标题完整命中目标商品、且评论同时带购买方案语境时继承视频商品信号。
      const inheritedProductSignal = titleMatchesProduct && hasPurchasePlan;
      const hasProductSignal = exactProduct || matchedParts > 0 || inheritedProductSignal;
      const score = (hasExplicitAmount ? 20 : 0) + (hasPurchasePlan ? 4 : 0)
        + (exactProduct ? 8 : 0) + matchedParts * 2 + (inheritedProductSignal ? 1 : 0)
        + Math.log10(rootLikes + 1);
      return { conversation, hasExplicitAmount, hasProductSignal, score };
    })
    .filter((item) => item.hasExplicitAmount && item.hasProductSignal)
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(0, limit))
    .map((item) => item.conversation);
}