/* FILMROOM — filter presets (30) */
(function () {
  'use strict';
  var PE = window.PE = window.PE || {};

  PE.CATEGORIES = [
    { id: 'all', name: '전체' },
    { id: 'daily', name: '데일리' },
    { id: 'film', name: '필름' },
    { id: 'cool', name: '쿨' },
    { id: 'beauty', name: '뷰티' },
    { id: 'mono', name: '흑백' }
  ];

  /* adj values: -100 ~ 100 (fade/grain/vignette/sharpen: 0 ~ 100)
     grade: additive RGB lift in shadow / mid / highlight ranges */
  PE.PRESETS = [
    { id: 'natural', name: '내추럴', cat: 'daily',
      adj: { exposure: 4, contrast: 5, saturation: 3, vibrance: 10, temperature: 3, highlights: -12, shadows: 8, sharpen: 8 } },
    { id: 'sunny', name: '맑은날', cat: 'daily',
      adj: { exposure: 9, contrast: 9, saturation: 6, vibrance: 12, temperature: 6, highlights: -16, shadows: 12, sharpen: 10 } },
    { id: 'softday', name: '소프트데이', cat: 'daily',
      adj: { exposure: 5, contrast: -9, saturation: -4, vibrance: 7, temperature: 4, highlights: -8, shadows: 15, fade: 11 } },
    { id: 'cafe', name: '카페', cat: 'daily',
      adj: { exposure: 3, contrast: 2, saturation: -2, temperature: 12, highlights: -10, shadows: 6, fade: 7 },
      grade: { hi: [9, 4, -3], mid: [3, 1, -1] } },
    { id: 'afternoon', name: '오후햇살', cat: 'daily',
      adj: { exposure: 6, contrast: 3, vibrance: 9, saturation: 2, temperature: 14, highlights: -18, shadows: 14 },
      grade: { hi: [8, 4, -4] } },
    { id: 'dailyglow', name: '데일리글로우', cat: 'daily',
      adj: { exposure: 4, contrast: 6, saturation: 5, vibrance: 14, highlights: -14, shadows: 10, sharpen: 10 } },

    { id: 'classicfilm', name: '클래식필름', cat: 'film',
      adj: { contrast: 10, saturation: -10, temperature: 5, fade: 14, grain: 18, highlights: -8, shadows: 4 },
      grade: { sh: [4, 2, 8], hi: [10, 6, 0] } },
    { id: 'vintage70', name: '빈티지70', cat: 'film',
      adj: { contrast: -10, saturation: -18, temperature: 17, fade: 26, grain: 26 },
      grade: { sh: [12, 4, 10], hi: [12, 10, -6] } },
    { id: 'polaroid', name: '폴라로이드', cat: 'film',
      adj: { exposure: 6, contrast: -6, saturation: -8, temperature: 8, fade: 20, grain: 12 },
      grade: { sh: [6, 6, 14], hi: [8, 6, 2] } },
    { id: 'grainbrown', name: '그레인브라운', cat: 'film',
      adj: { contrast: 4, saturation: -14, temperature: 18, fade: 16, grain: 30, vibrance: 6 },
      grade: { sh: [10, 4, 2] } },
    { id: 'cinema', name: '시네마', cat: 'film',
      adj: { contrast: 15, saturation: -6, temperature: -2, highlights: -12, shadows: 6, fade: 8, grain: 10 },
      grade: { sh: [0, 6, 14], hi: [14, 8, -2] } },
    { id: 'oldphoto', name: '옛사진', cat: 'film',
      adj: { contrast: -8, saturation: -26, temperature: 22, fade: 30, grain: 34 },
      grade: { sh: [14, 8, 0], hi: [10, 6, -4] } },

    { id: 'cooltone', name: '쿨톤', cat: 'cool',
      adj: { contrast: 5, temperature: -14, tint: -2, saturation: 2, highlights: -8 },
      grade: { sh: [0, 4, 10], hi: [-4, 2, 8] } },
    { id: 'soda', name: '소다', cat: 'cool',
      adj: { exposure: 6, saturation: 14, vibrance: 8, temperature: -10, highlights: -12, shadows: 8 },
      grade: { hi: [-6, 0, 10] } },
    { id: 'iceblue', name: '아이스블루', cat: 'cool',
      adj: { exposure: 4, contrast: 6, saturation: 8, temperature: -20, highlights: -16, fade: 6 },
      grade: { sh: [0, 6, 16] } },
    { id: 'moderngray', name: '모던그레이', cat: 'cool',
      adj: { contrast: 8, saturation: -30, temperature: -6, fade: 8, grain: 8 },
      grade: { sh: [0, 4, 12] } },
    { id: 'neonnight', name: '야간네온', cat: 'cool',
      adj: { exposure: -4, contrast: 16, saturation: 18, vibrance: 15, grain: 14 },
      grade: { sh: [0, 0, 18], hi: [16, 0, 10] } },
    { id: 'mintbreeze', name: '민트브리즈', cat: 'cool',
      adj: { exposure: 4, saturation: 6, tint: 14, temperature: -6, highlights: -10, shadows: 8, fade: 4 },
      grade: { hi: [-6, 8, 6] } },

    { id: 'peachglow', name: '피치글로우', cat: 'beauty',
      adj: { exposure: 5, saturation: 4, vibrance: 10, temperature: 8, highlights: -12, shadows: 14, sharpen: 8 },
      grade: { hi: [10, 4, 0] } },
    { id: 'pinkveil', name: '핑크베일', cat: 'beauty',
      adj: { exposure: 4, tint: 16, fade: 12, saturation: 2, highlights: -10, shadows: 10 },
      grade: { hi: [10, 0, 6] } },
    { id: 'crystal', name: '크리스탈', cat: 'beauty',
      adj: { exposure: 8, contrast: 6, saturation: 4, vibrance: 8, temperature: -2, highlights: -14, shadows: 10, sharpen: 14 } },
    { id: 'rosyskin', name: '로지스킨', cat: 'beauty',
      adj: { exposure: 3, tint: 12, temperature: 8, saturation: 6, vibrance: 8, highlights: -14, shadows: 16, fade: 6 },
      grade: { hi: [10, 2, 2] } },
    { id: 'cleanbeauty', name: '클린뷰티', cat: 'beauty',
      adj: { exposure: 6, contrast: 2, saturation: -4, vibrance: 6, temperature: 2, highlights: -10, shadows: 8, sharpen: 8 } },
    { id: 'softfocus', name: '소프트포커스', cat: 'beauty',
      adj: { exposure: 6, contrast: -10, saturation: -6, highlights: -20, shadows: 16, fade: 16 },
      grade: { hi: [8, 2, 4] } },

    { id: 'mono', name: '모노', cat: 'mono',
      adj: { saturation: -100, contrast: 8 } },
    { id: 'monohi', name: '하이콘', cat: 'mono',
      adj: { saturation: -100, contrast: 28, highlights: -10, shadows: -6 } },
    { id: 'silvergrain', name: '실버그레인', cat: 'mono',
      adj: { saturation: -100, contrast: 10, grain: 34, fade: 12 } },
    { id: 'brownmono', name: '브라운모노', cat: 'mono',
      adj: { saturation: -88, temperature: 22, fade: 14, grain: 10 },
      grade: { sh: [10, 6, 0], hi: [10, 8, 4] } },
    { id: 'noir', name: '누아르', cat: 'mono',
      adj: { saturation: -100, contrast: 32, shadows: -12, highlights: -16, sharpen: 10 } },
    { id: 'fadegray', name: '페이드그레이', cat: 'mono',
      adj: { saturation: -100, fade: 30, contrast: -6, grain: 12 } }
  ];

  PE.getPreset = function (id) {
    for (var i = 0; i < PE.PRESETS.length; i++) {
      if (PE.PRESETS[i].id === id) return PE.PRESETS[i];
    }
    return null;
  };
})();
