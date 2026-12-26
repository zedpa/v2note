export const concepts = [
  {
    id: 'todo-dates',
    title: '待办日期',
    goal: '找一天，安排一件事',
    variants: [
      {
        scene: 'date-split',
        label: 'A 弹性分屏',
        play: '拖动日历与任务之间的分界，选一天，再安排一件事。',
        inspiration: 'Stringers · Split Screen Elastic Sheet',
        references: [
          { label: '源代码', url: 'https://stringers.io/motion/code/expo/split-screen-elastic-sheet.tsx' },
          { label: '动态演示', url: 'https://stringers.io/motion/videos/expo/split-screen-elastic-sheet.mp4' },
        ],
      },
      {
        scene: 'date-dial',
        label: 'B 日期唱盘',
        play: '用拇指拨动唱盘，停在有空档的一天，再安排一件事。',
        inspiration: '用拇指拨动日期转盘，寻找任务空档。',
        references: [{ label: '触感转盘参考', url: 'https://stringers.io/en/motion/semicircle-tactile-wheel-picker/' }],
      },
      {
        scene: 'date-compose',
        label: 'C 中缝速记',
        play: '轻点分界直接输入，按住模拟说话，上下拖动开合日历。',
        inspiration: '把日历与任务之间的分界也用作随手记入口。',
        compareWith: 'date-split',
      },
      {
        scene: 'todo-date',
        label: '原版',
        play: '用原版日期条或日历选中一天，再查看当天的任务。',
        inspiration: '原版待办日期视图，作为比较基准。',
      },
    ],
  },
  {
    id: 'journal-layout',
    title: '日记排版',
    goal: '读回一天，找到当时的一句话',
    variants: [
      {
        scene: 'journal-folio',
        label: 'A 一日一页',
        play: '左右翻日，进入沉浸阅读，或调整正文字号。',
        inspiration: '中文散文集的纸页、段落留白与页眉日期。',
      },
      {
        scene: 'journal-thread',
        label: 'B 时光长卷',
        play: '拖动时间轴，点击定位原话，再展开阅读。',
        inspiration: '录音时间轴的定位和展开方式。',
      },
      {
        scene: 'diary',
        label: '原版',
        play: '浏览日记时间线，点开笔记卡片查看正文。',
        inspiration: '原版日记工作区，作为比较基准。',
      },
    ],
  },
];

export const defaultConcept = concepts[0];
export const conceptFor = (sceneId) => concepts.find((concept) => concept.variants.some((variant) => variant.scene === sceneId));
