const { waitForAppInitialization } = require('../../utils/index');
const { isDeveloperOpenid } = require('../../config/developer');
const { getSystemFoodIndex, markSystemFoodIndexStale } = require('../../utils/systemFoodIndex');
const { DEFAULT_CATEGORY_SUGGESTIONS } = require('../../config/foodCategories');
const { chooseRecognitionImages, uploadFoodImages } = require('../../utils/nutritionRecognition');
const { resolveCloudTempUrls } = require('../../utils/cloudTempUrlCache');
const { formatNutritionValue } = require('../../utils/nutritionComparison');

const NUTRIENT_FIELDS = [
  { key: 'protein', label: '蛋白质', unit: 'g' },
  { key: 'fat', label: '脂肪', unit: 'g' },
  { key: 'carbs', label: '碳水化合物', unit: 'g' },
  { key: 'fiber', label: '膳食纤维', unit: 'g' },
  { key: 'sodium', label: '钠', unit: 'mg' }
];
const KJ_PER_KCAL = 4.184;
const MAX_PHOTOS = 3;
const MAX_TAGS = 12;
const MAX_TAG_LENGTH = 24;
const DEFAULT_CATALOG_CATEGORIES = DEFAULT_CATEGORY_SUGGESTIONS.map(name => ({ name, children: [] }));
const CATEGORY_FIELDS = [
  { key: 'category', label: '分类', placeholder: '请选择分类' },
  { key: 'categoryLevel2', label: '二级分类', placeholder: '不选择二级分类' }
];

const PROTEIN_OPTIONS = [
  { value: 'natural', label: '天然蛋白' },
  { value: 'special', label: '特殊蛋白' }
];

const QUALITY_OPTIONS = [
  { value: 'regular', label: '普通蛋白' },
  { value: 'premium', label: '优质蛋白' }
];

const UNIT_OPTIONS = [
  { value: 'g', label: 'g' },
  { value: 'ml', label: 'ml' },
  { value: 'portion', label: '份' }
];

function createSelection(options, value, legacyLabel) {
  const index = options.findIndex((option) => option.value === value);
  if (index >= 0) return { options, index };
  return { options: [...options, { value, label: legacyLabel }], index: options.length };
}

function mergeCategories(...sources) {
  const categoryMap = new Map();
  for (const source of sources) {
    for (const { name, children } of source) {
      if (!name) continue;
      const names = categoryMap.get(name) || new Set();
      for (const child of children) if (child) names.add(child);
      categoryMap.set(name, names);
    }
  }
  return Array.from(categoryMap, ([name, names]) => ({ name, children: Array.from(names) }));
}

function createCategoryFields(editor, categories, previous = []) {
  const children = categories.find(item => item.name === editor.category)?.children || [];
  return CATEGORY_FIELDS.map(({ key, label, placeholder }, index) => {
    const value = editor[key];
    const choices = index === 0 ? categories.map(item => item.name) : children;
    const options = [placeholder, ...new Set([...choices, value].filter(Boolean))];
    const previousField = previous.find(item => item.key === key);
    return {
      key, label, placeholder, value, options, index: value ? options.lastIndexOf(value) : 0,
      disabled: index > 0 && !editor.category,
      expanded: previousField?.expanded || false,
      input: previousField?.input || ''
    };
  });
}

function photoEntries(item) {
  const files = [item.image, ...(Array.isArray(item.images) ? item.images : [])];
  return [...new Set(files.filter(file => typeof file === 'string' && file))]
    .map(file => ({ file, preview: file.startsWith('cloud://') ? '' : file }));
}

function mergeTags(tags, input) {
  const next = [...new Set([...tags, ...input.split(/[，,、；;]+/)].map(tag => tag.trim()).filter(Boolean))];
  if (next.length > MAX_TAGS || next.some(tag => tag.length > MAX_TAG_LENGTH)) {
    throw new Error(`最多添加 ${MAX_TAGS} 个标签，每个不超过 ${MAX_TAG_LENGTH} 字`);
  }
  return next;
}

function createEditor(item = {}) {
  const nutrition = item.nutritionPerBasis || {};
  const basis = item.nutritionBasis || {};
  const proteinSource = item.proteinSource || 'natural';
  const qualityDefault = item._id && proteinSource === 'natural' ? '' : 'regular';
  const proteinQuality = item.proteinQuality || qualityDefault;
  const unit = basis.unit || 'g';
  const legacyQualityLabels = new Map([['', '未标记'], ['mixed', '混合蛋白']]);

  return {
    id: item._id || '',
    revision: item.revision ?? null,
    requestId: `sf_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    sourceFoodCode: item.sourceFoodCode || '',
    protein: createSelection(PROTEIN_OPTIONS, proteinSource, proteinSource === 'mixed' ? '混合蛋白' : '沿用原来源'),
    quality: createSelection(QUALITY_OPTIONS, proteinQuality, legacyQualityLabels.get(proteinQuality) || '沿用原蛋白质量'),
    unit: createSelection(UNIT_OPTIONS, unit, `${unit}（原单位）`),
    name: item.name || '',
    category: item.category || '',
    categoryLevel2: item.categoryLevel2 || '',
    tags: Array.isArray(item.tags) ? item.tags : [],
    tagInput: '',
    aliasText: item.aliasText || '',
    quantity: String(basis.quantity ?? 100),
    photos: photoEntries(item),
    calories: String(nutrition.calories ?? ''),
    energyKjInput: '',
    nutrients: Object.fromEntries(NUTRIENT_FIELDS.map(({ key }) => [key, String(nutrition[key] ?? '')]))
  };
}

function nutritionNumber(value, label) {
  const input = value.trim();
  if (!input) return null;
  const number = Number(input);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${label}需填写大于或等于零的数字`);
  return number;
}

function buildFoodPayload(editor) {
  const name = editor.name.trim();
  const category = editor.category.trim();
  const quantity = Number(editor.quantity);
  const unit = editor.unit.options[editor.unit.index].value;
  if (!name) throw new Error('请输入食物名称');
  if (!category) throw new Error('请选择食物分类');
  if (!Number.isFinite(quantity) || quantity <= 0 || !unit) {
    throw new Error('请填写大于零的基准数量和单位');
  }

  const nutritionPerBasis = { calories: nutritionNumber(editor.calories, '热量') };
  for (const { key, label } of NUTRIENT_FIELDS) {
    nutritionPerBasis[key] = nutritionNumber(editor.nutrients[key], label);
  }

  const proteinSource = editor.protein.options[editor.protein.index].value;
  return {
    name,
    category,
    categoryLevel2: editor.categoryLevel2.trim(),
    tags: mergeTags(editor.tags, editor.tagInput),
    aliasText: editor.aliasText.trim(),
    proteinSource,
    proteinQuality: proteinSource === 'special' ? '' : editor.quality.options[editor.quality.index].value,
    nutritionBasis: { quantity, unit },
    nutritionPerBasis
  };
}

function confirmDialog(title, content, confirmText) {
  return new Promise((resolve, reject) => {
    wx.showModal({ title, content, confirmText, success: (result) => resolve(result.confirm), fail: reject });
  });
}

Page({
  data: {
    checkingAccess: true,
    hasAccess: false,
    accessError: '',
    searchInput: '',
    keyword: '',
    items: [],
    nextOffset: null,
    listLoading: false,
    listError: '',
    operationError: '',
    pendingId: '',
    editor: null,
    editorError: '',
    editorConflict: false,
    saving: false,
    choosingPhotos: false,
    categories: DEFAULT_CATALOG_CATEGORIES,
    categoryFields: [],
    categorySaving: false,
    maxPhotos: MAX_PHOTOS,
    nutrientFields: NUTRIENT_FIELDS
  },

  onLoad() {
    this.checkAccess();
  },

  onUnload() {
    this.closed = true;
  },

  async checkAccess() {
    this.setData({ checkingAccess: true, accessError: '' });
    try {
      await waitForAppInitialization();
      if (this.closed) return;
      const openid = getApp().globalData.openid || wx.getStorageSync('openid') || '';
      const hasAccess = isDeveloperOpenid(openid);
      this.setData({ hasAccess, checkingAccess: false });
      if (hasAccess) await this.loadList();
    } catch (error) {
      if (!this.closed) this.setData({ checkingAccess: false, accessError: error.message || '校验权限失败' });
    }
  },

  async callManager(data) {
    const { result } = await wx.cloud.callFunction({ name: 'systemFoodManager', data });
    if (result?.ok) return result;
    if (result?.code === 'NO_PERMISSION' && !this.closed) this.setData({ hasAccess: false, editor: null });
    const error = new Error(result?.message || '系统食物库操作失败，请重试');
    error.code = result?.code;
    throw error;
  },

  async loadList(offset = 0, keyword = this.data.keyword) {
    const request = this.listRequest = (this.listRequest || 0) + 1;
    this.setData({
      keyword,
      listLoading: true,
      listError: '',
      ...(offset ? {} : { items: [], nextOffset: null })
    });
    try {
      const result = await this.callManager({ action: 'list', keyword, offset });
      if (this.closed || request !== this.listRequest) return;
      let items = result.items;
      if (offset) {
        const currentItems = new Map(this.data.items.map((item) => [item._id, item]));
        for (const item of items) currentItems.set(item._id, item);
        items = Array.from(currentItems.values());
      }
      this.setData({ items, nextOffset: result.nextOffset, listLoading: false });
    } catch (error) {
      if (this.closed || request !== this.listRequest) return;
      this.setData({ listLoading: false, listError: error.message || '加载失败，请重试' });
    }
  },

  onSearchInput(event) {
    this.setData({ searchInput: event.detail.value });
  },

  search(event) {
    const value = event.detail?.value ?? this.data.searchInput;
    const keyword = value.trim();
    this.setData({ searchInput: keyword, operationError: '' });
    this.loadList(0, keyword);
  },

  clearSearch() {
    this.setData({ searchInput: '', operationError: '' });
    this.loadList(0, '');
  },

  loadMore() {
    if (!this.data.listLoading && this.data.nextOffset !== null) this.loadList(this.data.nextOffset);
  },

  retryList() {
    this.loadList(this.data.nextOffset ?? 0);
  },

  showAddEditor() {
    if (this.data.pendingId || this.data.saving || this.data.categorySaving) return;
    this.openEditor();
  },

  showEditEditor(event) {
    this.readEditor(event.currentTarget.dataset.id);
  },

  reloadEditor() {
    this.readEditor(this.data.editor?.id);
  },

  async readEditor(id) {
    if (!id || this.data.pendingId || this.data.saving || this.data.choosingPhotos || this.data.categorySaving) return;
    this.setData({ pendingId: id, operationError: '' });
    try {
      const { item } = await this.callManager({ action: 'get', id });
      if (!this.closed) this.openEditor(item);
    } catch (error) {
      if (this.closed) return;
      const field = this.data.editor ? 'editorError' : 'operationError';
      this.setData({ [field]: error.message || '读取系统食物失败，请重试' });
    } finally {
      if (!this.closed) this.setData({ pendingId: '' });
    }
  },

  openEditor(item) {
    const editor = createEditor(item);
    this.uploadedFoodImages = {};
    this.setData({
      editor,
      editorError: '',
      editorConflict: false,
      operationError: '',
      categoryFields: createCategoryFields(editor, this.data.categories)
    });
    this.loadCategories();
    this.resolvePhotoPreviews(editor.requestId);
  },

  async loadCategories() {
    if (this.categoriesLoading || this.categoriesLoaded) return;
    this.categoriesLoading = true;
    try {
      let loaded;
      try {
        loaded = (await this.callManager({ action: 'listCategories' })).categories;
        if (!Array.isArray(loaded)) throw new Error('分类目录格式无效');
        this.categoriesLoaded = true;
      } catch (error) {
        if (this.closed || error.code === 'NO_PERMISSION') return;
        // 线上云函数尚未提供分类接口时，仍能从公共食物索引补充分类。
        const foods = await getSystemFoodIndex({ preferLocal: true });
        loaded = foods.map(food => ({
          name: food.categoryLevel1 || food.category,
          children: [food.categoryLevel2]
        }));
      }
      if (this.closed || !this.data.hasAccess) return;
      const { editor, categoryFields } = this.data;
      const categories = mergeCategories(this.data.categories, loaded);
      this.setData({
        categories,
        ...(editor ? { categoryFields: createCategoryFields(editor, categories, categoryFields) } : {})
      });
    } catch (_) {
      // 无法读取公共索引时，继续提供和个人食物一致的预置分类。
    } finally {
      this.categoriesLoading = false;
    }
  },

  selectCategory(key, value, categories = this.data.categories) {
    const { editor, categoryFields } = this.data;
    const changedPrimary = key === 'category' && editor.category !== value;
    const nextEditor = { ...editor, [key]: value, ...(changedPrimary ? { categoryLevel2: '' } : {}) };
    const creators = categoryFields.filter(field => field.key !== key && !changedPrimary);
    this.setData({
      categories,
      'editor.category': nextEditor.category,
      'editor.categoryLevel2': nextEditor.categoryLevel2,
      categoryFields: createCategoryFields(nextEditor, categories, creators),
      editorError: ''
    });
  },

  onCategorySelection(event) {
    const field = this.activeCategoryField(event);
    const index = Number(event.detail.value);
    if (!field || !Number.isInteger(index) || index < 0 || index >= field.options.length) return;
    if (index === 0 && field.key === 'category') return;
    this.selectCategory(field.key, index ? field.options[index] : '');
  },

  activeCategoryField(event) {
    const { editor, pendingId, saving, categorySaving, categoryFields } = this.data;
    if (!editor || pendingId || saving || categorySaving) return null;
    return categoryFields.find(field => field.key === event.currentTarget.dataset.field && !field.disabled);
  },

  toggleCategoryCreator(event) {
    const field = this.activeCategoryField(event);
    if (!field) return;
    const index = this.data.categoryFields.indexOf(field);
    this.setData({ [`categoryFields[${index}].expanded`]: !field.expanded });
  },

  onCustomCategoryInput(event) {
    const field = this.activeCategoryField(event);
    if (!field) return;
    const index = this.data.categoryFields.indexOf(field);
    this.setData({ [`categoryFields[${index}].input`]: event.detail.value });
  },

  async addCustomCategory(event) {
    const field = this.activeCategoryField(event);
    if (!field) return;
    let name = (event.detail?.value ?? field.input).trim();
    if (!name) {
      wx.showToast({ title: '请输入分类名称', icon: 'none' });
      return;
    }
    const existing = field.options.slice(1).find(value => value.toLowerCase() === name.toLowerCase());
    if (existing) {
      this.selectCategory(field.key, existing);
      return;
    }
    const { editor } = this.data;
    const parent = field.key === 'categoryLevel2' ? editor.category : '';
    this.setData({ categorySaving: true, editorError: '' });
    try {
      let persisted = true;
      try {
        const { category } = await this.callManager({ action: 'addCategory', name, parent });
        name = category.name;
      } catch (error) {
        if (!['UNKNOWN_ACTION', 'CATEGORY_STORE_MISSING'].includes(error.code)) throw error;
        persisted = false;
      }
      if (this.closed || this.data.editor?.requestId !== editor.requestId) return;
      const added = { name: parent || name, children: parent ? [name] : [] };
      this.selectCategory(field.key, name, mergeCategories(this.data.categories, [added]));
      wx.showToast({ title: persisted ? '分类已添加' : '分类将随食物保存', icon: 'none' });
    } catch (error) {
      if (!this.closed && this.data.editor?.requestId === editor.requestId) {
        this.setData({ editorError: error.message || '新增分类失败，请重试' });
      }
    } finally {
      if (!this.closed) this.setData({ categorySaving: false });
    }
  },

  closeEditor() {
    if (this.data.saving || this.data.pendingId || this.data.choosingPhotos || this.data.categorySaving) return;
    const refresh = this.data.editorConflict && !this.data.editor?.id;
    this.uploadedFoodImages = null;
    this.setData({ editor: null, editorError: '', editorConflict: false });
    if (refresh) this.loadList();
  },

  onEditorInput(event) {
    const { field } = event.currentTarget.dataset;
    const { value } = event.detail;
    this.setData({ [`editor.${field}`]: value });
  },

  onSelectionChange(event) {
    const { field } = event.currentTarget.dataset;
    this.setData({ [`editor.${field}.index`]: Number(event.detail.value) });
  },

  applyKjToKcal() {
    const { editor, saving, pendingId } = this.data;
    if (!editor || saving || pendingId) return;
    const input = editor.energyKjInput.trim();
    const kcal = input ? Number(input) / KJ_PER_KCAL : NaN;
    if (!Number.isFinite(kcal) || kcal < 0 || kcal > 1e7) {
      wx.showToast({ title: '请填写有效的 kJ 数值', icon: 'none' });
      return;
    }
    this.setData({ 'editor.calories': formatNutritionValue(kcal), editorError: '' });
    wx.showToast({ title: '已换算为 kcal', icon: 'success' });
  },

  addTags(event) {
    const { tags, tagInput } = this.data.editor;
    try {
      this.setData({
        'editor.tags': mergeTags(tags, event.detail?.value ?? tagInput),
        'editor.tagInput': '',
        editorError: ''
      });
    } catch (error) {
      this.setData({ editorError: error.message });
    }
  },

  removeTag(event) {
    const { tag } = event.currentTarget.dataset;
    this.setData({ 'editor.tags': this.data.editor.tags.filter(item => item !== tag) });
  },

  async resolvePhotoPreviews(requestId) {
    const files = this.data.editor.photos.filter(photo => !photo.preview).map(photo => photo.file);
    if (!files.length) return;
    const urls = await resolveCloudTempUrls(files);
    if (this.closed || this.data.editor?.requestId !== requestId) return;
    this.setData({ 'editor.photos': this.data.editor.photos.map(photo => ({
      ...photo, preview: photo.preview || urls.get(photo.file) || ''
    })) });
  },

  async choosePhotos() {
    const { editor, choosingPhotos, saving } = this.data;
    if (!editor || choosingPhotos || saving || editor.photos.length >= MAX_PHOTOS) return;
    const active = () => !this.closed && this.data.editor?.requestId === editor.requestId;
    this.setData({ choosingPhotos: true });
    try {
      const paths = await chooseRecognitionImages({ count: MAX_PHOTOS - editor.photos.length });
      if (!active()) return;
      const existing = this.data.editor.photos;
      const selected = new Set(existing.map(photo => photo.file));
      const photos = [...new Set(paths)].filter(file => !selected.has(file))
        .map(file => ({ file, preview: file, pending: true }));
      this.setData({ 'editor.photos': [...existing, ...photos], editorError: '' });
    } catch (error) {
      if (active() && !/cancel/i.test(error.errMsg || '')) {
        this.setData({ editorError: error.message || '选取图片失败，请重试' });
      }
    } finally {
      if (active()) this.setData({ choosingPhotos: false });
    }
  },

  setPhotoCover(event) {
    const { editor, choosingPhotos, saving } = this.data;
    if (!editor || choosingPhotos || saving) return;
    const index = Number(event.currentTarget.dataset.index);
    const photo = editor.photos[index];
    if (!photo || index === 0) return;
    this.setData({ 'editor.photos': [photo, ...editor.photos.filter((_, position) => position !== index)] });
  },

  removePhoto(event) {
    const { editor, choosingPhotos, saving } = this.data;
    if (!editor || choosingPhotos || saving) return;
    const index = Number(event.currentTarget.dataset.index);
    this.setData({ 'editor.photos': editor.photos.filter((_, position) => position !== index) });
  },

  async previewPhoto(event) {
    const { requestId, photos } = this.data.editor;
    const photo = photos[Number(event.currentTarget.dataset.index)];
    if (!photo) return;
    const missing = photos.filter(item => !item.preview).map(item => item.file);
    const resolved = missing.length ? await resolveCloudTempUrls(missing) : new Map();
    if (this.closed || this.data.editor?.requestId !== requestId) return;
    const current = photo.preview || resolved.get(photo.file);
    if (!current) return wx.showToast({ title: '暂时无法预览，请重试', icon: 'none' });
    const urls = photos.map(item => item.preview || resolved.get(item.file)).filter(Boolean);
    wx.previewImage({ current, urls });
  },

  async savePhotos(photos) {
    const env = getApp().globalData.cloudEnvId;
    const results = await Promise.allSettled(photos.map(async photo => {
      if (!photo.pending) return photo.file;
      const [fileId] = await uploadFoodImages([photo.file], env, this.uploadedFoodImages, { system: true });
      return fileId;
    }));
    // 等全部上传结束再允许重试，已成功的图片直接复用云文件 ID。
    if (results.some(result => result.status === 'rejected')) throw new Error('部分图片上传失败，请重试保存');
    return results.map(result => result.value);
  },

  async saveEditor() {
    const { editor, editorConflict, saving, pendingId, choosingPhotos, categorySaving } = this.data;
    if (!editor || editorConflict || saving || pendingId || choosingPhotos || categorySaving) return;
    this.setData({ saving: true, editorError: '' });
    try {
      const food = buildFoodPayload(editor);
      food.images = await this.savePhotos(editor.photos);
      if (this.closed) return;
      await this.callManager({
        action: 'save',
        id: editor.id,
        requestId: editor.requestId,
        ...(editor.id ? { expectedRevision: editor.revision } : {}),
        food
      });
      markSystemFoodIndexStale();
      if (this.closed) return;
      this.uploadedFoodImages = null;
      const categories = mergeCategories(this.data.categories, [{ name: food.category, children: [food.categoryLevel2] }]);
      this.setData({ editor: null, categories });
      wx.showToast({ title: '已保存', icon: 'success' });
      await this.loadList();
    } catch (error) {
      if (this.closed) return;
      const editorConflict = error.code === 'CONFIG_CONFLICT';
      const editorError = editorConflict && !editor.id
        ? '这次新增可能已保存。请返回列表确认后再新增。'
        : error.message || '保存失败，请重试';
      this.setData({ editorError, editorConflict });
    } finally {
      if (!this.closed) this.setData({ saving: false });
    }
  },

  async changeStatus(event) {
    const id = event.currentTarget.dataset.id;
    const item = this.data.items.find(({ _id }) => _id === id);
    if (!item || this.data.pendingId || this.data.saving) return;
    const archive = item.status !== 'archived';
    const label = archive ? '下架' : '恢复';
    const effect = archive ? '下架后，该食物将从系统库中隐藏，已记录的食物仍会保留。' : '恢复后，所有用户可以从系统库选择该食物。';
    this.setData({ pendingId: id, operationError: '' });
    try {
      const confirmed = await confirmDialog(`${label}系统食物`, `确定${label}「${item.name}」？${effect}`, label);
      if (!confirmed || this.closed) return;
      await this.callManager({
        action: 'setStatus',
        id,
        expectedRevision: item.revision,
        status: archive ? 'archived' : 'active'
      });
      markSystemFoodIndexStale();
      if (this.closed) return;
      wx.showToast({ title: `已${label}`, icon: 'success' });
      await this.loadList();
    } catch (error) {
      if (this.closed) return;
      this.setData({ operationError: error.message || `${label}失败，请重试` });
      if (error.code === 'CONFIG_CONFLICT') await this.loadList();
    } finally {
      if (!this.closed) this.setData({ pendingId: '' });
    }
  }
});
