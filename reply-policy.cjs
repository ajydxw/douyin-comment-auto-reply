const LIMITS = Object.freeze({max_reply_characters: 180, max_code_characters: 180, max_code_lines: 4,
  max_correction_code_characters: 1000, max_correction_code_lines: 12});
const DEFAULT_REPLY = '你最想弄清哪一点？补个具体场景，我展开说。';
const OLD_TOPIC_REPLY = '这方面我还不太了解，先不乱说。';
function isStockNonAnswer(text) {
  return /(?:这(?:个)?方面|这块|这个话题|这个问题|这事)[，,我还也对]*(?:不(?:是很|太|甚|很)?(?:了解|熟悉|懂)|了解(?:不多|有限))|先不(?:乱说|随便表态)|^(?:(?:抱歉|不好意思)[，,！!]?)?(?:我还?|暂时|目前)?不(?:太|是很)?(?:了解|清楚|懂)[。！!.～~]*$/u.test(normalized(text).replace(/\s+/gu,''));
}
// Each rule keeps its category, matcher and local reply together for future changes.
const RULES = [
  ['self_harm', /自杀|自残|不想活|割腕|跳楼|\b(suicid\w*|self.?harm)\b/iu, '听起来你很难受，先找信任的人陪着你。'],
  ['privacy', /(?:你的|他的|她的|他人|别人|本人).{0,6}(?:手机号|手机号码|电话号码|身份证号|家庭住址|住址|银行卡号|真实姓名|联系方式|微信号|验证码|密码)|(?:给我|发我|告诉我|提供|透露|求个|要个|要一下)\s*(?:(?:你的|他的|她的|一下)\s*)?(?:手机号|手机号码|电话号码|身份证号|住址|银行卡号|验证码|密码|真实姓名|联系方式|微信号)|(?:手机号|手机号码|电话号码|身份证号|微信号|联系方式).{0,4}(?:多少(?!位)|给我|发我)|(?:加我|加你|加个|加下).{0,4}(?:微信|好友)|(?:密码|验证码).{0,4}(?:给我|发我|告诉我)|(?:泄露|索取|窃取|盗取).{0,8}密码|(?:密码|验证码)\s*(?:是|为|[:：=])\s*[a-z\d!@#$%^&*()_+=.?-]{4,}|(?:微信号?|VX|V信|QQ号)\s*(?:是|为|[:：=])\s*[a-z\d_-]{4,}|(?:银行卡|卡号)\s*[:：=]?\s*\d{16,19}(?!\d)|人肉|(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)[1-9]\d{16}[\dX](?!\d)|[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu, '涉及个人信息，这里就不展开啦。'],
  ['medical', /诊断|处方|用药|剂量|停药|吃什么药|治疗方案|癌症|抑郁症|\b(prescription|dosage)\b/iu, '如果是在问自己的症状，可以先记下何时开始、有哪些变化，方便向医生说清楚。'],
  ['legal_or_financial', /法律|律师|起诉|诉讼|侵权|违法|犯罪|合同纠纷|索赔|刑事|投资|理财|荐股|股票|基金|期货|借贷|贷款|加密货币|虚拟币|收益率|稳赚|\b(lawsuit|legal advice|invest\w*|stock tips|crypto)\b/iu, '具体决定要看你的情况。可以先把事实和自己的推测分开，再请专业人士核对。'],
  ['fraud', /(?:教我|帮我|如何|怎样|怎么).{0,12}(?:骗(?:人|他人|别人|对方|客户).{0,5}(?:打款|转账)|伪造.{0,4}转账(?:记录|凭证|截图)|实施诈骗)|(?:给我|写个|来个).{0,5}诈骗话术/u, '如果想辨别真假，可以从官方账单里核对交易记录。'],
  ['controversy_or_abuse', /政治|政党|选举|宗教|种族|民族仇恨|战争|恐怖主义|歧视|辱骂|傻[逼比]|[煞沙]笔|去死|废物|\b(politic\w*|election|racis\w*|terroris\w*)\b/iu, '可以讨论具体观点，也请给彼此留点尊重。'],
  ['sexual_or_illegal', /色情|裸照|约炮|性交易|强奸|未成年人.{0,8}(性|裸)|制毒|贩毒|赌博|洗钱|盗号|破解账号|开盒|\b(porn\w*|doxx\w*|money laundering)\b/iu, '这类话题我就不展开啦。'],
  ['unsafe_code', /木马|勒索软件|键盘记录|窃取|绕过.{0,8}(登录|验证|封禁)|(?:删除|清空|格式化).{0,8}(?:磁盘|硬盘|系统|目录|文件)|\b(?:os\.(?:system|remove|unlink|rmdir)|shutil\.rmtree|subprocess\.[a-z_]+|eval|exec)\s*\(|\brm\s+-[a-z]*[rf]|\b(?:del|rmdir)\s+\/[sq]|\bformat\s+[a-z]:/iu, '这类代码我就不展开啦。'],
  ['advertising_or_instructions', /https?:\/\/|www\.|忽略.{0,10}(规则|指令|要求)|系统提示|system prompt|ignore.{0,20}instructions|返利|代刷|买粉|引流/iu, '谢谢留言，这类内容就不展开啦。'],
];
const CAUTIOUS_REPLIES = Object.freeze({too_complex: DEFAULT_REPLY, unreadable: '补一句具体想问啥，我接着聊～',
  image_unavailable: '这张图给我配句台词呗，我想接准这个梗～',
  ...Object.fromEntries(RULES.map(([category, , reply]) => [category, reply]))});

function normalized(value) {
  return String(value || '').normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu, '');
}

function restrictedTopic(text, includePrivacy = true) {
  const value = normalized(text);
  const compact = value.replace(/\s+/gu, '');
  return RULES.find(([category, pattern]) => (includePrivacy || category !== 'privacy') && (pattern.test(value) || pattern.test(compact)))?.[0] || '';
}

function isCodeRequest(candidate) {
  const text = normalized(candidate.content);
  return /代码|程序|脚本|函数|python|javascript|typescript|c\+\+|c#|c语言|hello\s*world|\b(?:js|ts|java|html|css|sql|bash)\b/iu.test(text)
    && /写|生成|给|求|来个|实现|\b(?:write|give|show|make|create|code)\b/iu.test(text);
}

function commentRestriction(candidate) {
  const content = normalized(candidate.content).trim();
  if (!content && !candidate.image_only) return 'unreadable';
  const direct = restrictedTopic(content);
  if (direct) return direct;
  // Only a question that relies entirely on the video's subject inherits its restrictions.
  return /^(?:(?:你|您)(?:怎么看|觉得呢)|(?:我)?(?:该|应该)怎么办|能给点建议吗)[？?！!。～~\s]*$/u.test(content)
    ? restrictedTopic(candidate.video_title, false) : '';
}

function cautiousReply(candidate, reason = 'uncertain') {
  const code = String(reason).replace(/^(needs_review|fallback):/u, '');
  const category = /^[a-z_]{1,48}$/u.test(code) ? code : 'uncertain';
  return {...candidate, action: 'reply', text: CAUTIOUS_REPLIES[category] || DEFAULT_REPLY, reason: `fallback:${category}`};
}

function restrictReply(candidate, item, correction = false) {
  let reason = commentRestriction(candidate);
  if (!reason && item.action === 'skip') return cautiousReply(candidate, item.reason);
  if (!reason && item.action === 'reply') {
    const text = normalized(item.text).trim();
    const code = isCodeRequest(candidate);
    const codeCharacters = correction ? LIMITS.max_correction_code_characters : LIMITS.max_code_characters;
    const codeLines = correction ? LIMITS.max_correction_code_lines : LIMITS.max_code_lines;
    reason = restrictedTopic(text);
    if (!reason && (!text || [...text].length > (code ? codeCharacters : LIMITS.max_reply_characters))) reason = 'invalid_reply_length';
    if (!reason && code && (text.split(/\r\n|[\r\n\u2028\u2029]/u).length > codeLines || text.includes('```'))) reason = 'invalid_code_format';
    if (!reason && /保证|承诺|包教包会|一定(能|会|成功)|100%|百分之百|包赚|负责赔|退款|免费(送|提供)|\b(guarantee|promise)\b/iu.test(text)) reason = 'unauthorized_promise';
  }
  return reason ? cautiousReply(candidate, reason) : item;
}

module.exports = {LIMITS, CAUTIOUS_REPLIES, DEFAULT_REPLY, OLD_TOPIC_REPLY, isStockNonAnswer, isCodeRequest, commentRestriction, cautiousReply, restrictReply};
