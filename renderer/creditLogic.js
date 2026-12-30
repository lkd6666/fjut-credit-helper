/**
 * 福建理工大学公选课学分统计与智能选课推荐核心引擎
 * 前后端通用（支持浏览器全局挂载与 Node.js require 测试）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CreditLogic = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 各年级培养方案学分要求
  const CREDIT_REQUIREMENTS = {
    '2018-2021': {
      label: '2018–2021级培养方案',
      total: 10.0,
      note: '2018–2021级全校性公共选修课须修满 10 学分，含创新创业与科技创新实践必修模块。',
      modules: [
        { name: '创新创业类课程', required: 1.5, aliases: ['创新创业类课程', '创新创业模块', 'R'] },
        { name: '科技创新与实践活动', required: 1.5, aliases: ['科技创新与实践活动', 'J'] }
      ]
    },
    '2022-2025': {
      label: '2022–2025级培养方案',
      total: 8.0,
      note: '2022–2025级全校性公共选修课须修满 8 学分，并分别达标创新创业、公共艺术、四史教育三大必修模块。',
      modules: [
        { name: '创新创业模块', required: 1.5, aliases: ['创新创业模块', '创新创业类课程', 'R'] },
        { name: '公共艺术与艺术实践类课程', required: 2.0, aliases: ['公共艺术与艺术实践类课程', '公共艺术课程与艺术实践模块', 'Q'] },
        { name: '四史教育类课程', required: 1.5, aliases: ['四史教育类课程', '四史教育模块', 'O'] }
      ]
    },
    '2026+': {
      label: '2026级通识拓展方案（参考）',
      total: 8.0,
      note: '2026级已启用新版「通识拓展课程」六大归属模块；此处暂按 8 学分及艺术/五史核心模块参考统计，具体以2026级培养方案为准。',
      modules: [
        { name: '艺术鉴赏与审美体验', required: 2.0, aliases: ['艺术鉴赏与审美体验', '公共艺术课程与艺术实践模块', '公共艺术与艺术实践类课程', 'Q'] },
        { name: '五史教育与家国情怀', required: 1.5, aliases: ['五史教育与家国情怀', '四史教育模块', '四史教育类课程', 'O'] }
      ]
    }
  };

  // 课程归属别名映射（用于归类统计与推荐匹配）
  const MODULE_MAPPING = {
    '创新创业模块': ['创新创业模块', '创新创业类课程', 'R'],
    '创新创业类课程': ['创新创业类课程', '创新创业模块', 'R'],
    '科技创新与实践活动': ['科技创新与实践活动', 'J'],
    '公共艺术与艺术实践类课程': ['公共艺术课程与艺术实践模块', '公共艺术与艺术实践类课程', 'Q'],
    '四史教育类课程': ['四史教育模块', '四史教育类课程', 'O'],
    '自我修养模块': ['自我修养模块', 'A'],
    '适应社会与生存发展能力模块': ['适应社会与生存发展能力模块', 'B'],
    '法律教育模块': ['法律教育模块', 'C'],
    '中华传统与文化模块': ['中华传统与文化模块', 'D'],
    '跨文化交往能力模块': ['跨文化交往能力模块', 'E'],
    '人文精神与科学精神模块': ['人文精神与科学精神模块', 'F'],
    '生态与环境意识模块': ['生态与环境意识模块', 'G'],
    '自然科学类课程': ['自然科学类课程', 'I'],
    '人文社会科学类通识教育课程': ['人文社会科学类通识教育课程', 'N'],
    '数字素养模块': ['数字素养模块', 'P'],
    // 2026级通识拓展课程六大模块
    '全球视野与文化传承': ['全球视野与文化传承'],
    '海洋文化与生态文明': ['海洋文化与生态文明'],
    '工程伦理与社会发展': ['工程伦理与社会发展'],
    '艺术鉴赏与审美体验': ['艺术鉴赏与审美体验', '公共艺术课程与艺术实践模块', 'Q'],
    '五史教育与家国情怀': ['五史教育与家国情怀', '四史教育模块', 'O'],
    '自然基础与创新探索': ['自然基础与创新探索']
  };

  function getRequirementByGrade(gradeInput) {
    const g = parseInt(gradeInput, 10) || 2024;
    if (g >= 2026) return CREDIT_REQUIREMENTS['2026+'];
    if (g >= 2022) return CREDIT_REQUIREMENTS['2022-2025'];
    return CREDIT_REQUIREMENTS['2018-2021'];
  }

  function parseCredit(val) {
    const n = parseFloat(String(val ?? '').trim());
    return Number.isFinite(n) ? n : 0;
  }

  function isPublicElective(course) {
    const nature = String(course['课程性质'] || '');
    const category = String(course['课程类别'] || '');
    return (
      nature.includes('全校性公共选修') ||
      nature.includes('通识拓展') ||
      nature.includes('通识选修') ||
      category.includes('通识选修')
    );
  }

  /**
   * 精准判断成绩是否合格（修复了原版“合格”先于“不合格”误判的 Bug）
   */
  function evaluateGrade(gradeStr) {
    if (gradeStr === null || gradeStr === undefined || String(gradeStr).trim() === '') {
      return { passed: false, isRetake: false, valid: false };
    }
    const raw = String(gradeStr).trim();
    const lower = raw.toLowerCase();

    const retakeKeywords = ['补考', '重修'];
    const isRetake = retakeKeywords.some((kw) => raw.includes(kw));

    // 先判断明确的不合格关键词，避免“不合格/未合格/不及格/未及格”被正向词误匹配
    const failKeywords = ['不合格', '未合格', '不及格', '未及格', '不通过', '未通过', '缺考', '作弊', '违纪', '取消', '缓考', 'fail'];
    if (failKeywords.some((kw) => lower.includes(kw)) || lower === 'f') {
      return { passed: false, isRetake: false, valid: true };
    }

    const passKeywords = ['合格', '通过', '优秀', '良好', '中等', '及格', '免修', 'pass'];
    if (passKeywords.some((kw) => lower.includes(kw)) || lower === 'p') {
      return { passed: true, isRetake, valid: true };
    }

    // 尝试提取数字成绩
    const numMatch = raw.match(/-?\d+(?:\.\d+)?/);
    if (numMatch) {
      const score = parseFloat(numMatch[0]);
      if (Number.isFinite(score)) {
        return { passed: score >= 60, isRetake, valid: true };
      }
    }

    return { passed: false, isRetake: false, valid: true };
  }

  /**
   * 检查课程归属是否匹配指定模块
   */
  function matchesModule(courseModule, targetModuleName, targetAliases) {
    if (!courseModule) return false;
    const cm = String(courseModule).trim();
    const aliases = targetAliases || MODULE_MAPPING[targetModuleName] || [targetModuleName];
    for (const alias of aliases) {
      if (!alias) continue;
      // 单字母代码需精确匹配，避免如 "A" 误匹配英文单词
      if (alias.length === 1) {
        if (cm === alias) return true;
      } else if (cm === alias || cm.includes(alias) || alias.includes(cm)) {
        return true;
      }
    }
    return false;
  }

  /**
   * 检查 2026-2027-2 可选课程是否匹配目标年级
   */
  function matchesTargetGrade(courseGradeText, studentGrade) {
    const g = String(studentGrade || '').trim();
    const text = String(courseGradeText || '').trim();
    if (!g || !text) return true;
    // 无具体年级限制（如“全年级可选”、“不限”、“全部”或不含 20xx 年份数字）默认匹配所有年级
    if (/全年级|不限|全部|所有/.test(text) || !/20\d{2}/.test(text)) {
      return true;
    }
    const numGrade = parseInt(g, 10);
    if (numGrade >= 2026) {
      return text.includes(g) || text.includes('2026');
    }
    if (numGrade <= 2021) {
      return !text.includes('2026') || text.includes(g);
    }
    return text.includes(g);
  }

  /**
   * 规范化课程唯一键（用于跨学期重修/重复选课去重）
   */
  function getCourseUniqueKey(course) {
    const code = String(course['课程代码'] || '').trim().toUpperCase();
    const name = String(course['课程名称'] || '').trim();
    return code || (name ? `name:${name}` : '');
  }

  /**
   * 将学年学期转为可比较的排序权重（越大越新）
   */
  function getTermSortWeight(course) {
    const yearMatch = String(course['学年'] || '').match(/(\d{4})/);
    const year = yearMatch ? parseInt(yearMatch[1], 10) : 0;
    const semStr = String(course['学期'] || '').trim();
    const sem = semStr === '1' || semStr === '3' ? 1 : semStr === '2' || semStr === '12' ? 2 : (parseInt(semStr, 10) || 0);
    return year * 10 + sem;
  }

  /**
   * 职业生涯规划特殊折算规则（原 1.0 学分按 2.0 学分核算）
   */
  function resolveEffectiveCredit(course) {
    let credit = parseCredit(course['学分']);
    const cname = String(course['课程名称'] || '');
    let adjusted = false;
    if ((cname.includes('大学生职业生涯规划') || cname.includes('就业指导')) && credit === 1.0) {
      credit = 2.0;
      adjusted = true;
    }
    return { credit, adjusted };
  }

  /**
   * 为单条选课记录查找成绩（优先按学年学期精确匹配，再回退到课程总览）
   */
  function lookupCourseGrade(course, gradesMap) {
    const code = String(course['课程代码'] || '').trim();
    const name = String(course['课程名称'] || '').trim();
    const xnm = String(course['学年'] || '').trim();
    const xqm = String(course['学期'] || '').trim();

    if (xnm && xqm) {
      if (code && gradesMap[`term:${xnm}|${xqm}|${code}`]) {
        return gradesMap[`term:${xnm}|${xqm}|${code}`];
      }
      if (name && gradesMap[`termName:${xnm}|${xqm}|${name}`]) {
        return gradesMap[`termName:${xnm}|${xqm}|${name}`];
      }
    }
    return (code && gradesMap[code]) || (name && gradesMap[`name:${name}`]) || null;
  }

  /**
   * 计算全部学分统计与明细（支持重修/多次选课去重，避免同一门课重复叠加学分）
   */
  function analyzeCredits({ courses = [], gradesMap = {}, grade = '2024', aiTrainingPassed = false, aiTrainingOverride = null }) {
    const req = getRequirementByGrade(grade);
    const effectiveAiPassed = aiTrainingOverride !== null ? Boolean(aiTrainingOverride) : Boolean(aiTrainingPassed);

    const publicAll = [];
    const otherAll = [];

    for (const course of courses) {
      const gradeInfo = lookupCourseGrade(course, gradesMap);
      const isPub = isPublicElective(course);
      const { credit: effCredit, adjusted: careerAdjusted } = isPub
        ? resolveEffectiveCredit(course)
        : { credit: parseCredit(course['学分']), adjusted: false };

      const enriched = {
        ...course,
        _key: getCourseUniqueKey(course),
        _termWeight: getTermSortWeight(course),
        _isPublic: isPub,
        _effectiveCredit: effCredit,
        _careerAdjusted: careerAdjusted,
        _grade: gradeInfo ? gradeInfo.grade : null,
        _passed: gradeInfo ? Boolean(gradeInfo.passed) : null,
        _retake: gradeInfo ? Boolean(gradeInfo.retake) : false,
        _hasGrade: Boolean(gradeInfo),
        _duplicateIgnored: false,
        _resolvedByRetake: false,
        _status: !gradeInfo
          ? 'pending'
          : gradeInfo.passed
            ? gradeInfo.retake
              ? 'retake'
              : 'passed'
            : 'failed'
      };

      if (isPub) {
        publicAll.push(enriched);
      } else {
        otherAll.push(enriched);
      }
    }

    // 同一门公选课可能因重修/多次选课出现多条记录：按课程唯一键去重核算，避免重复累加学分
    const passedByKey = new Map();
    const pendingByKey = new Map();
    const failedByKey = new Map();
    const passedKeys = new Set();

    // 第一轮：收集所有已通过公选课（同课只保留最新一学期的一条计分）
    for (const c of publicAll) {
      if (c._hasGrade && c._passed) {
        const key = c._key || `idx_${passedByKey.size}`;
        passedKeys.add(key);
        const existing = passedByKey.get(key);
        if (!existing) {
          passedByKey.set(key, c);
        } else if (c._termWeight >= existing._termWeight) {
          existing._duplicateIgnored = true;
          c._retake = existing._retake || c._retake;
          if (c._retake) c._status = 'retake';
          passedByKey.set(key, c);
        } else {
          c._duplicateIgnored = true;
        }
      }
    }

    // 第二轮：若某门课后续已通过，其历史挂科/重复选课记录标记为已重修通过，不再误报不合格或待出分
    for (const c of publicAll) {
      const key = c._key;
      if (c._hasGrade && c._passed) continue;

      if (key && passedKeys.has(key)) {
        c._resolvedByRetake = true;
        const winCourse = passedByKey.get(key);
        if (winCourse && c._hasGrade && !c._passed) {
          winCourse._retake = true;
          winCourse._status = 'retake';
        }
        continue;
      }

      if (!c._hasGrade) {
        const pKey = key || `pending_${pendingByKey.size}`;
        const existing = pendingByKey.get(pKey);
        if (!existing || c._termWeight >= existing._termWeight) {
          if (existing) existing._duplicateIgnored = true;
          pendingByKey.set(pKey, c);
        } else {
          c._duplicateIgnored = true;
        }
      } else {
        const fKey = key || `failed_${failedByKey.size}`;
        const existing = failedByKey.get(fKey);
        if (!existing || c._termWeight >= existing._termWeight) {
          if (existing) existing._duplicateIgnored = true;
          failedByKey.set(fKey, c);
        } else {
          c._duplicateIgnored = true;
        }
      }
    }

    // 若某门课此前挂科、当前学期正在重修（待出分），仍保留在待出分中并标明曾未通过
    const passedPublic = Array.from(passedByKey.values());
    const pendingPublic = Array.from(pendingByKey.values());
    const failedPublic = Array.from(failedByKey.values()).filter((c) => !c._key || !pendingByKey.has(c._key));
    const retakeCount = passedPublic.filter((c) => c._retake).length;
    const duplicateIgnoredCount = publicAll.filter((c) => c._duplicateIgnored).length;

    // 统计合格公选课学分（含大学生职业生涯规划特殊折算规则）
    const moduleBuckets = {}; // rawModuleName -> { credit, courses[] }
    let pureCourseCredits = 0;
    let careerPlanningAdjusted = false;

    for (const course of passedPublic) {
      const rawModule = String(course['课程归属'] || '未分类模块').trim() || '未分类模块';
      const credit = course._effectiveCredit;
      if (course._careerAdjusted) careerPlanningAdjusted = true;

      if (!moduleBuckets[rawModule]) {
        moduleBuckets[rawModule] = { credit: 0, courses: [] };
      }
      moduleBuckets[rawModule].credit = +(moduleBuckets[rawModule].credit + credit).toFixed(2);
      moduleBuckets[rawModule].courses.push(course);
      pureCourseCredits = +(pureCourseCredits + credit).toFixed(2);
    }

    const aiTrainingCredit = effectiveAiPassed ? 2.0 : 0.0;
    const totalCredits = +(pureCourseCredits + aiTrainingCredit).toFixed(2);
    const pendingCredits = +pendingPublic.reduce((s, c) => s + c._effectiveCredit, 0).toFixed(2);
    const failedCredits = +failedPublic.reduce((s, c) => s + parseCredit(c['学分']), 0).toFixed(2);

    // 核算必修模块
    const matchedRawModules = new Set();
    const requiredModulesProgress = [];
    const missingModules = [];

    for (const modDef of req.modules) {
      let earned = 0;
      const modCourses = [];
      for (const [rawMod, bucket] of Object.entries(moduleBuckets)) {
        if (matchesModule(rawMod, modDef.name, modDef.aliases)) {
          earned = +(earned + bucket.credit).toFixed(2);
          modCourses.push(...bucket.courses);
          matchedRawModules.add(rawMod);
        }
      }
      const deficit = Math.max(0, +(modDef.required - earned).toFixed(2));
      const satisfied = earned >= modDef.required;
      const item = {
        name: modDef.name,
        required: modDef.required,
        earned,
        deficit,
        satisfied,
        percent: Math.min(100, Math.round((earned / modDef.required) * 100)),
        aliases: modDef.aliases,
        courses: modCourses
      };
      requiredModulesProgress.push(item);
      if (!satisfied) {
        missingModules.push(item);
      }
    }

    // 其他已修模块
    const otherModules = [];
    for (const [rawMod, bucket] of Object.entries(moduleBuckets)) {
      if (!matchedRawModules.has(rawMod) && bucket.credit > 0) {
        otherModules.push({
          name: rawMod,
          earned: bucket.credit,
          courses: bucket.courses
        });
      }
    }
    otherModules.sort((a, b) => b.earned - a.earned);

    const totalDeficit = Math.max(0, +(req.total - totalCredits).toFixed(2));
    const totalSurplus = Math.max(0, +(totalCredits - req.total).toFixed(2));
    const allSatisfied = missingModules.length === 0 && totalCredits >= req.total;

    return {
      requirement: req,
      grade: String(grade),
      allCourses: [...publicAll, ...otherAll],
      publicCourses: publicAll,
      otherCourses: otherAll,
      passedPublic,
      failedPublic,
      pendingPublic,
      retakeCount,
      duplicateIgnoredCount,
      pureCourseCredits,
      aiTrainingCredit,
      aiTrainingDetected: Boolean(aiTrainingPassed),
      aiTrainingEffective: effectiveAiPassed,
      careerPlanningAdjusted,
      totalCredits,
      requiredTotal: req.total,
      totalDeficit,
      totalSurplus,
      totalPercent: Math.min(100, Math.round((totalCredits / req.total) * 100)),
      pendingCredits,
      projectedTotalCredits: +(totalCredits + pendingCredits).toFixed(2),
      failedCredits,
      requiredModulesProgress,
      missingModules,
      otherModules,
      allSatisfied
    };
  }

  /**
   * 基于当前激活的选课表生成智能推荐
   */
  function generateRecommendations({ catalog = [], analysis = null, grade = '2024', onlyMatchGrade = true, catalogTitle = '' }) {
    const passedCodes = new Set();
    const passedNames = new Set();
    const pendingCodes = new Set();
    const pendingNames = new Set();
    const failedCodes = new Set();
    const failedNames = new Set();

    if (analysis) {
      for (const c of analysis.passedPublic || []) {
        if (c['课程代码']) passedCodes.add(String(c['课程代码']).trim());
        if (c['课程名称']) passedNames.add(String(c['课程名称']).trim());
      }
      for (const c of analysis.pendingPublic || []) {
        if (c['课程代码']) pendingCodes.add(String(c['课程代码']).trim());
        if (c['课程名称']) pendingNames.add(String(c['课程名称']).trim());
      }
      for (const c of analysis.failedPublic || []) {
        if (c['课程代码']) failedCodes.add(String(c['课程代码']).trim());
        if (c['课程名称']) failedNames.add(String(c['课程名称']).trim());
      }
    }

    const missingModules = analysis ? analysis.missingModules || [] : [];
    const totalDeficit = analysis ? analysis.totalDeficit || 0 : 0;
    const allSatisfied = analysis ? Boolean(analysis.allSatisfied) : false;

    const results = [];

    for (let idx = 0; idx < catalog.length; idx++) {
      const course = catalog[idx];
      const code = String(course['课程代码'] || '').trim();
      const name = String(course['课程名称'] || '').trim();
      const courseModule = String(course['课程归属'] || '').trim();
      const gradeMatch = matchesTargetGrade(course['选课年级'], grade);

      if (onlyMatchGrade && !gradeMatch) continue;

      const isPassed = (code && passedCodes.has(code)) || (name && passedNames.has(name));
      const isPending = (code && pendingCodes.has(code)) || (name && pendingNames.has(name));
      const isFailed = (code && failedCodes.has(code)) || (name && failedNames.has(name));

      // 计算推荐等级与理由
      let priority = 0; // 3=急需必修模块, 2=补足总学分, 1=兴趣拓展/未查询浏览, 0=已修通过
      let reason = '';
      let matchedMissingModule = null;

      if (isPassed) {
        priority = 0;
        reason = '已修读并通过';
      } else if (analysis) {
        for (const m of missingModules) {
          if (matchesModule(courseModule, m.name, m.aliases)) {
            priority = 3;
            matchedMissingModule = m.name;
            reason = `急需 · ${m.name}还差 ${m.deficit.toFixed(1)} 学分`;
            break;
          }
        }
        if (priority === 0) {
          if (totalDeficit > 0) {
            priority = 2;
            reason = `补足总学分 · 还差 ${totalDeficit.toFixed(1)} 学分`;
          } else if (allSatisfied) {
            priority = 1;
            reason = '学分已达标 · 可按兴趣选修';
          } else {
            priority = 1;
            reason = '可选通识课程';
          }
        }
      } else {
        priority = 1;
        reason = catalogTitle ? `${catalogTitle} 可选课程` : '本学期可选通识课程';
      }

      if (isFailed && !isPassed) {
        reason = `曾未通过可重修 · ${reason}`;
      } else if (isPending && !isPassed) {
        reason = `待出分/已选过 · ${reason}`;
      }

      // 分类标签（超星网课 / 校内网课 / 实验公选 / 线下课堂）
      const campus = String(course['校区名称'] || '');
      const note = String(course['备注'] || '');
      let courseTypeTag = '线下课程';
      if (note.includes('超星')) {
        courseTypeTag = '超星网课';
      } else if (campus.includes('网络') || note.includes('网络课程')) {
        courseTypeTag = '校内网课';
      } else if (note.includes('实验')) {
        courseTypeTag = '实验公选';
      }

      results.push({
        ...course,
        _id: `${code}-${idx}`,
        _gradeMatch: gradeMatch,
        _isPassed: isPassed,
        _isPending: isPending,
        _isFailed: isFailed,
        _priority: priority,
        _reason: reason,
        _matchedMissingModule: matchedMissingModule,
        _courseTypeTag: courseTypeTag
      });
    }

    // 排序：急需必修模块 > 补足总学分 > 其余 > 已修通过；同优先级优先网络课/高学分/大名额
    results.sort((a, b) => {
      if (b._priority !== a._priority) return b._priority - a._priority;
      if (a._isPending !== b._isPending) return a._isPending ? 1 : -1;
      if (a._gradeMatch !== b._gradeMatch) return a._gradeMatch ? -1 : 1;
      const aOnline = a['校区名称'] === '网络课程' ? 1 : 0;
      const bOnline = b['校区名称'] === '网络课程' ? 1 : 0;
      if (bOnline !== aOnline) return bOnline - aOnline;
      if (parseCredit(b['学分']) !== parseCredit(a['学分'])) return parseCredit(b['学分']) - parseCredit(a['学分']);
      return (Number(b['任务人数']) || 0) - (Number(a['任务人数']) || 0);
    });

    return results;
  }

  /**
   * 生成可复制的纯文本学分统计报告
   */
  function buildTextReport(analysis, catalogTitle = '全校通识选修课可选课程') {
    if (!analysis) return '';
    const lines = [];
    lines.push('================================================');
    lines.push(`  福建理工大学 公选课学分统计报告 (${analysis.requirement.label})`);
    lines.push('================================================');
    lines.push('');
    lines.push(`【总学分】 ${analysis.totalCredits.toFixed(1)} / ${analysis.requiredTotal.toFixed(1)} 学分 (${analysis.totalDeficit === 0 ? '已达标' : `还差 ${analysis.totalDeficit.toFixed(1)} 学分`})`);
    lines.push(`  - 合格公选课：${analysis.passedPublic.length} 门，共 ${analysis.pureCourseCredits.toFixed(1)} 学分`);
    if (analysis.careerPlanningAdjusted) {
      lines.push('  - 注：大学生职业生涯规划/就业指导已按培养方案折算为 2.0 学分');
    }
    if (analysis.duplicateIgnoredCount > 0) {
      lines.push(`  - 注：已自动合并 ${analysis.duplicateIgnoredCount} 条同课程重复/重修选课记录，避免重复计分`);
    }
    if (analysis.aiTrainingCredit > 0) {
      lines.push(`  - 人工智能综合能力提升培训：+${analysis.aiTrainingCredit.toFixed(1)} 学分`);
    }
    if (analysis.pendingPublic.length > 0) {
      lines.push(`  - 待出分公选课：${analysis.pendingPublic.length} 门（${analysis.pendingCredits.toFixed(1)} 学分，全部通过后预计 ${analysis.projectedTotalCredits.toFixed(1)} 学分）`);
    }
    if (analysis.failedPublic.length > 0) {
      lines.push(`  - 不合格公选课：${analysis.failedPublic.length} 门（${analysis.failedCredits.toFixed(1)} 学分，不计入）`);
    }
    lines.push('');
    lines.push('【必修模块进度】');
    for (const m of analysis.requiredModulesProgress) {
      lines.push(`  ${m.satisfied ? '[已达标]' : '[未达标]'} ${m.name}：${m.earned.toFixed(1)} / ${m.required.toFixed(1)} 学分${m.satisfied ? '' : `（还差 ${m.deficit.toFixed(1)} 学分）`}`);
    }
    if (analysis.otherModules.length > 0) {
      lines.push('');
      lines.push('【其他已修模块】');
      for (const m of analysis.otherModules) {
        lines.push(`  - ${m.name}：${m.earned.toFixed(1)} 学分`);
      }
    }
    if (analysis.failedPublic.length > 0) {
      lines.push('');
      lines.push('【不合格课程提醒】');
      for (const c of analysis.failedPublic) {
        lines.push(`  * ${c['课程名称']}（${parseCredit(c['学分']).toFixed(1)}学分，成绩：${c._grade || '未知'}）`);
      }
    }
    lines.push('');
    lines.push(`【结论】 ${analysis.allSatisfied ? '恭喜！您的公选课总学分及各必修模块均已全部达标。' : `仍有未达标项，请结合「${catalogTitle}」优先补齐所缺模块与学分。`}`);
    return lines.join('\n');
  }

  return {
    CREDIT_REQUIREMENTS,
    MODULE_MAPPING,
    getRequirementByGrade,
    parseCredit,
    isPublicElective,
    evaluateGrade,
    matchesModule,
    matchesTargetGrade,
    analyzeCredits,
    generateRecommendations,
    buildTextReport
  };
});
