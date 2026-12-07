const { waitForAppInitialization } = require('../../utils/index');
const { currentContext, invalidateSearchForBaby } = require('../../utils/searchSession');
const { recognitionCapabilities, pendingConfirmation, recoverConfirmation,
  chooseRecognitionImages, prepareRecognitionImages } = require('../../utils/nutritionRecognition');
const { measureCaptureRegion, cropCaptureImage } = require('./captureImage');
const FoodCategoryModel = require('../../models/foodCategory');
const { REPORT_OCR_TYPES, REPORT_MAX_PHOTOS } = require('../../constants/reportTypes');
const { REPORT_OCR_ENTRY_ENABLED, getReportOcrAccess } = require('../../utils/reportOcrAccess');
const { isModelQuotaExhausted, formatRecognitionMessage } = require('../../utils/recognitionErrors');
const FOOD_CATEGORIES = ['主食及谷薯', '蔬菜类', '水果类', '肉禽类', '水产类', '乳类及制品', '蛋类', '豆制品', '婴幼儿辅食', '零食', '饮品', '甜品', '油脂及调味品'];

Page({
  data: {
    babyUid: '', babyName: '', formSessionId: 0, available: false, loading: true, loadingSlow: false,
    error: '', reasonCode: '', modelQuotaExhausted: false, pending: null, recovering: false, capturing: false,
    existing: null, categories: FOOD_CATEGORIES,
    cameraActive: false, cameraReady: false, cameraError: '', cameraPermissionDenied: false,
    cameraGeneration: 0, recognitionOpen: false, navTop: 24, navHeight: 44, navRight: 100,
    packageCapture: false, reportCapture: false, reportType: '', reportTypeName: '选择报告类型',
    reportOcrEntryEnabled: REPORT_OCR_ENTRY_ENABLED,
    reportPhotos: [], maxReportPhotos: REPORT_MAX_PHOTOS,
    photoSlots: [{ label: '① 营养成分表', path: '' }, { label: '② 包装正面', path: '' }], activePhotoSlot: 0, packageReady: false,
    proteinOptions: [
      { label: '天然蛋白（优质）', value: 'natural', quality: 'premium' },
      { label: '天然蛋白（普通）', value: 'natural', quality: 'regular' },
      { label: '特殊蛋白', value: 'special', quality: '' },
      { label: '天然蛋白（混合）', value: 'natural', quality: 'mixed' }
    ]
  },
  onLoad(options = {}) {
    this._epoch = 0; this._captureEpoch = 0; this._unloaded = false;
    this._pageVisible = false; this._cameraSuspended = false; this._layoutVersion = 0;
    this._reportPhotoSequence = 0;
    this.setData({ fromSearch: options.from === 'search' });
    this.updateNavigationLayout();
  },
  updateNavigationLayout() {
    const windowInfo = wx.getWindowInfo();
    const menu = wx.getMenuButtonBoundingClientRect();
    const menuAvailable = menu && menu.width > 0 && menu.height > 0 && menu.top > 0;
    const navHeight = menuAvailable ? Math.max(44, menu.height) : 44;
    // 按微信胶囊的中心对齐，同时保留至少 44px 的返回点击区。
    this.setData({ navTop: menuAvailable ? menu.top + (menu.height - navHeight) / 2 : (windowInfo.statusBarHeight || 0) + 4,
      navHeight,
      navRight: menuAvailable ? windowInfo.windowWidth - menu.left + 12 : 100 });
  },
  onResize() { this._layoutVersion++; this.updateNavigationLayout(); },
  async onShow() {
    this._pageVisible = true;
    const epoch = ++this._epoch;
    clearTimeout(this._availabilityTimer);
    this.setData({ loading: true, loadingSlow: false, error: '', reasonCode: '', modelQuotaExhausted: false });
    this._availabilityTimer = setTimeout(() => {
      if (!this._unloaded && epoch === this._epoch && this.data.loading) this.setData({ loadingSlow: true });
    }, 1200);
    this.syncCamera();
    try {
      await waitForAppInitialization();
      if (epoch !== this._epoch || this._unloaded) return;
      const context = currentContext();
      const key = context.accountKey + ':' + context.babyUid;
      if (key !== this._contextKey) {
        this._contextKey = key; this._captureEpoch++;
        this._recoveryRequest = null;
        this._cameraSuspended = false;
        this.resetPhotoSlots();
        this.setData({ babyUid: context.babyUid, babyName: context.babyName,
          formSessionId: this.data.formSessionId + 1, existing: null,
          available: false, capturing: false, recovering: false, recognitionOpen: false, reportPhotos: [], categories: FOOD_CATEGORIES });
      }
      if (!context.accountKey || !context.babyUid) {
        this.setData({ loading: false, available: false, pending: null,
          reasonCode: 'FORBIDDEN', error: '请先选择宝宝，再识别资料' });
        return;
      }
      this.setData({ pending: this.data.reportCapture ? null : pendingConfirmation(context.babyUid) });
      this.syncCamera();
      // 分类读取和识别能力分别处理，分类故障不阻断相机及识别服务。
      FoodCategoryModel.getCategories(context.babyUid).then(custom => {
        if (this.isCurrent(epoch, key)) this.setData({ categories: [...new Set([...FOOD_CATEGORIES,
          ...(Array.isArray(custom) ? custom : []).map(item => item.name).filter(Boolean)])] });
      }).catch(() => {});
      const config = await this.getAvailability(key, context.babyUid);
      if (!this.isCurrent(epoch, key)) return;
      this.setData({ available: config.available === true, loading: false,
        modelQuotaExhausted: !config.available && isModelQuotaExhausted(config),
        reasonCode: config.reasonCode || '', error: config.available ? '' : formatRecognitionMessage(config.message) || '识别服务暂时不可用，请重试' });
    } catch (error) {
      if (epoch !== this._epoch || this._unloaded) return;
      this.setData({ loading: false, available: false,
        modelQuotaExhausted: isModelQuotaExhausted(error),
        reasonCode: error.code || 'SERVICE_UNAVAILABLE', error: error.message || '暂时无法识别，请重试' });
    } finally {
      if (epoch === this._epoch && !this._unloaded) {
        clearTimeout(this._availabilityTimer); this.setData({ loadingSlow: false }); this.syncCamera();
      }
    }
  },
  async getAvailability(key, babyUid) {
    // 从相册或权限设置返回时复用短期预检；正式识别仍由云端逐次验证权限与额度。
    const reportCapture = this.data.reportCapture;
    const capabilityKey = key + (reportCapture ? ':report' : ':nutrition');
    const cached = this._availability;
    if (cached && cached.key === capabilityKey && cached.result.available && Date.now() - cached.at < 60000) return cached.result;
    if (this._availabilityRequest && this._availabilityRequest.key === capabilityKey) return this._availabilityRequest.promise;
    const request = { key: capabilityKey };
    request.promise = (reportCapture ? getReportOcrAccess(babyUid) : recognitionCapabilities({ babyUid })).then(result => {
      if (!this._unloaded && key === this._contextKey) this._availability = { key: capabilityKey, result, at: Date.now() };
      return result;
    }).finally(() => { if (this._availabilityRequest === request) this._availabilityRequest = null; });
    this._availabilityRequest = request;
    return request.promise;
  },
  isCurrent(epoch, key) {
    const current = currentContext();
    return !this._unloaded && epoch === this._epoch && key === current.accountKey + ':' + current.babyUid;
  },
  onHide() {
    this._pageVisible = false;
    if (this._cancelPhoto) this._cancelPhoto();
    this.syncCamera();
  },
  onUnload() {
    this.invalidatePreparationBatch();
    this._unloaded = true; this._pageVisible = false; this._epoch++; this._captureEpoch++; this._cameraContext = null;
    clearTimeout(this._availabilityTimer); this._availability = null;
    if (this._cancelPhoto) this._cancelPhoto();
  },
  syncCamera() {
    if (this._unloaded) return;
    const cameraActive = !!(this._pageVisible && !this._cameraSuspended && !this.data.recognitionOpen &&
      !this.data.pending && !this.data.existing && !this.data.cameraError && (this.data.loading || this.data.available));
    if (cameraActive === this.data.cameraActive) return;
    this._cameraContext = null;
    this.setData({ cameraActive, cameraReady: false, cameraGeneration: this.data.cameraGeneration + 1 });
  },
  onCameraReady(event) {
    if (!this.isCurrentCamera(event)) return;
    this._cameraContext = wx.createCameraContext();
    this.setData({ cameraReady: true });
  },
  isCurrentCamera(event) {
    return !this._unloaded && this._pageVisible && this.data.cameraActive &&
      Number(event.currentTarget.dataset.generation) === this.data.cameraGeneration;
  },
  onCameraError(event) {
    if (!this.isCurrentCamera(event)) return;
    const generation = this.data.cameraGeneration;
    this.setData({ cameraReady: false, cameraError: '无法打开相机，请检查微信的相机权限，或从相册选择。' });
    wx.getSetting({ success: result => {
      if (this._unloaded || generation + 1 !== this.data.cameraGeneration || !this.data.cameraError) return;
      const denied = result.authSetting['scope.camera'] === false;
      this.setData({ cameraPermissionDenied: denied,
        cameraError: denied ? '允许使用相机后即可拍摄，也可以直接从相册选择。' : this.data.cameraError });
    } });
    this.syncCamera();
  },
  onCameraStopped(event) {
    if (!this.isCurrentCamera(event) || this._cameraSuspended) return;
    this.setData({ cameraReady: false, cameraError: '相机已暂停，点击重新开启后继续拍摄。' });
    this.syncCamera();
  },
  resumeCamera() {
    if (this.data.capturing || this.data.recognitionOpen) return;
    if (this.data.cameraPermissionDenied) {
      wx.openSetting({ success: result => {
        if (!this._unloaded && result.authSetting['scope.camera']) {
          this.setData({ cameraError: '', cameraPermissionDenied: false }); this.syncCamera();
        }
      } });
      return;
    }
    this.setData({ cameraError: '', cameraPermissionDenied: false }); this.syncCamera();
  },
  onRecognitionVisibility(event) {
    const open = event.detail.open === true;
    const patch = { recognitionOpen: open };
    if (!open && this.data.recognitionOpen) {
      this.invalidatePreparationBatch();
      // 关闭核对层即结束本次前台操作，不等待已失效的云请求返回。
      this._captureEpoch++; this._cameraSuspended = false; patch.capturing = false;
    }
    this.setData(patch, () => this.syncCamera());
  },
  goBack() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/daily-feeding/index' }) }); },
  showPhotoHelp() {
    if (this.data.capturing) return;
    wx.showModal({ title: '拍摄提示',
      content: this.data.reportCapture
        ? '同一份报告最多添加6张，可逐页拍摄或从相册多选，不要混入不同检测日期的报告。拍齐后点右侧识别；点缩略图可查看或移除。每张图片计一次识别，结果合并后再确认创建。大生化暂仅支持手动录入。'
        : `食材、做好的菜选“拍食物”，拍清全貌；有营养成分表的食品选“拍包装”，分别拍营养表和包装正面。${REPORT_OCR_ENTRY_ENABLED ? '检测报告选“报告”。' : ''}奶粉请到奶粉管理中按包装手动填写。`, showCancel: false, confirmText: '知道了' });
  },
  retryAvailability() {
    if (!this.data.loading && !this.data.capturing) { this._availability = null; return this.onShow(); }
  },
  async selectCaptureMode(event) {
    const mode = event.currentTarget.dataset.mode;
    if (mode === 'report' && !REPORT_OCR_ENTRY_ENABLED) return;
    const currentMode = this.data.reportCapture ? 'report' : this.data.packageCapture ? 'package' : 'food';
    if (!['food', 'package', 'report'].includes(mode) || mode === currentMode ||
        this.data.capturing || this.data.recovering || this.data.pending || this._reportTypeChoosing) return;
    const component = this.selectComponent('#scanner');
    if (component && component.isBusy()) return;
    const serviceChanged = this.data.reportCapture !== (mode === 'report');
    this.resetPhotoSlots();
    this._captureEpoch++;
    this.setData({ packageCapture: mode === 'package', reportCapture: mode === 'report', error: '' });
    if (serviceChanged) await this.onShow();
    if (!this._unloaded && this._pageVisible && this.data.reportCapture && this.data.available && !this.data.reportType) this.chooseReportType();
  },
  async chooseReportType() {
    if (!this.data.reportCapture || this.data.capturing || this._reportTypeChoosing) return '';
    this._reportTypeChoosing = true;
    const key = this._contextKey;
    try {
      const result = await wx.showActionSheet({ itemList: REPORT_OCR_TYPES.map(type => type.name) });
      if (this._unloaded || !this.data.reportCapture || !this.isCurrent(this._epoch, key)) return '';
      const type = REPORT_OCR_TYPES[result.tapIndex];
      if (!type) return '';
      this.setData({ reportType: type.key, reportTypeName: type.name });
      return type.key;
    } catch (error) {
      if (!this._unloaded && !/cancel/i.test(error.errMsg || error.message || '')) wx.showToast({ title: '无法选择报告类型，请重试', icon: 'none' });
      return '';
    } finally {
      this._reportTypeChoosing = false;
    }
  },
  resetPhotoSlots() {
    this.invalidatePreparationBatch();
    this.setData({ photoSlots: [{ label: '① 营养成分表', path: '' }, { label: '② 包装正面', path: '' }], activePhotoSlot: 0, packageReady: false });
  },
  selectPhotoSlot(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (this.data.capturing || this.data.recognitionOpen || ![0, 1].includes(index)) return;
    // 先拍营养表；已有图片的位置可选中后重拍或从相册替换。
    if (index === 1 && !this.data.photoSlots[0].path) return;
    // 重拍会建立新的采集批次，旧准备结果即使晚到也不能再被接管。
    if (this.data.photoSlots[index].path) this.invalidatePreparationBatch();
    this.setData({ activePhotoSlot: index, packageReady: false, error: '' });
  },
  removePhotoSlot(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!this.data.packageCapture || this.data.capturing || this.data.recognitionOpen || this.data.pending ||
        this.data.recovering || ![0, 1].includes(index) || !this.data.photoSlots[index].path) return;
    this.invalidatePreparationBatch();
    const slots = this.data.photoSlots.map((slot, slotIndex) => slotIndex === index ? { label: slot.label, path: '' } : slot);
    this.setData({ photoSlots: slots, activePhotoSlot: slots[0].path ? index : 0, packageReady: false, error: '' });
  },
  invalidatePreparationBatch(batch = this._preparationBatch) {
    if (!batch || this._preparationBatch !== batch) return;
    batch.active = false; this._preparationBatch = null;
    const component = this.selectComponent('#scanner');
    if (component) component.cancelPreviewPreparation(batch.token);
  },
  ensurePreparationBatch(component) {
    const context = currentContext(); const contextKey = context.accountKey + ':' + context.babyUid;
    const imageCount = this.data.packageCapture ? 2 : 1;
    let batch = this._preparationBatch;
    if (!batch || !batch.active || batch.contextKey !== contextKey || batch.imageCount !== imageCount) {
      this.invalidatePreparationBatch();
      batch = { token: {}, active: true, contextKey, imageCount };
      this._preparationBatch = batch;
    }
    component.preparePreview({ batchToken: batch.token, imageCount,
      isCurrent: () => {
        const current = currentContext();
        return !this._unloaded && batch.active && this._preparationBatch === batch &&
          contextKey === current.accountKey + ':' + current.babyUid &&
          imageCount === (this.data.packageCapture ? 2 : 1);
      } });
    return batch;
  },
  takePhoto() { return this.data.reportCapture ? this.startReport('camera') : this.data.packageCapture && this.data.packageReady ? this.recognizePackage() : this.start('camera'); },
  chooseAlbum() { return this.data.reportCapture ? this.startReport('album') : this.start('album'); },
  async startReport(source) {
    if (!this.data.reportCapture || !this.data.available || this.data.loading || this.data.capturing || this._reportTypeChoosing || this._reportPhotoManaging) return;
    if (this.data.reportPhotos.length >= REPORT_MAX_PHOTOS) {
      wx.showToast({ title: '最多添加6张，请先移除不需要的图片', icon: 'none' }); return;
    }
    const reportType = this.data.reportType || await this.chooseReportType();
    if (!reportType || !this.data.reportCapture || !this.data.available || this.data.loading || this.data.capturing) return;
    if (source === 'camera' && (!this.data.cameraReady || !this._cameraContext)) return;
    const epoch = ++this._captureEpoch;
    const key = this._contextKey;
    this.setData({ capturing: true, error: '' });
    try {
      let photos;
      if (source === 'camera') {
        // 分页或分段拍摄时仍保留原图，不按食物取景框裁切。
        const captured = await this.capturePhoto();
        photos = [{ tempFilePath: captured.tempImagePath }];
      } else {
        const media = await wx.chooseMedia({ count: REPORT_MAX_PHOTOS - this.data.reportPhotos.length,
          mediaType: ['image'], sizeType: ['original'], sourceType: ['album'] });
        photos = media?.tempFiles || [];
      }
      if (!this.isCurrentCapture(epoch, key)) return;
      const additions = photos.filter(photo => photo?.tempFilePath).map(photo => ({
        id: 'report-photo-' + (++this._reportPhotoSequence), tempFilePath: photo.tempFilePath, size: photo.size || 0
      }));
      this.setReportPhotos([...this.data.reportPhotos, ...additions].slice(0, REPORT_MAX_PHOTOS));
      if (source === 'camera' && additions.length) wx.showToast({ title: '已添加，可继续拍摄', icon: 'none' });
    } catch (error) {
      if (this.isCurrentCapture(epoch, key) && !/cancel/i.test(error.errMsg || error.message || '')) {
        this.setData({ error: error.message || '无法添加图片，请重试' });
      }
    } finally {
      if (this.isCurrentCapture(epoch, key)) { this.setData({ capturing: false }); this.syncCamera(); }
    }
  },
  setReportPhotos(photos) {
    this.setData({ reportPhotos: photos.map((photo, index) => ({ ...photo, number: index + 1 })) });
  },
  async manageReportPhoto(event) {
    const photo = this.data.reportPhotos.find(item => item.id === event.currentTarget.dataset.id);
    if (!photo || this.data.capturing || this._reportPhotoManaging) return;
    this._reportPhotoManaging = true;
    const key = this._contextKey;
    try {
      const result = await wx.showActionSheet({ itemList: ['查看原图', '移除这一张'] });
      if (!this.isCurrent(this._epoch, key)) return;
      if (result.tapIndex === 0) wx.previewImage({ current: photo.tempFilePath,
        urls: this.data.reportPhotos.map(item => item.tempFilePath) });
      else if (result.tapIndex === 1) this.setReportPhotos(this.data.reportPhotos.filter(item => item.id !== photo.id));
    } catch (_) { /* 取消操作时保留已有图片。 */ }
    finally { this._reportPhotoManaging = false; }
  },
  onRightAction() {
    if (this.data.reportCapture && this.data.reportPhotos.length) return this.submitReportPhotos();
    this.showPhotoHelp();
  },
  async submitReportPhotos() {
    if (!this.data.reportCapture || !this.data.reportPhotos.length || this.data.loading || !this.data.available
      || this.data.capturing || this._reportPhotoManaging || this._reportTypeChoosing) return;
    const context = currentContext();
    const key = this._contextKey;
    const epoch = ++this._captureEpoch;
    const photos = this.data.reportPhotos.map(photo => ({ ...photo }));
    this._cameraSuspended = true;
    this.setData({ capturing: true, error: '' });
    this.syncCamera();
    try {
      await new Promise((resolve, reject) => wx.navigateTo({
        url: '/pkg-report/report-recognition/index?type=' + encodeURIComponent(this.data.reportType),
        success: result => {
          try {
            result.eventChannel.emit('reportPhotosSelected', { photos, babyUid: context.babyUid, accountKey: context.accountKey });
            // 结果页接管本次图片，返回相机即可开始下一份报告。
            this.setReportPhotos([]);
            resolve();
          } catch (error) { reject(error); }
        },
        fail: reject
      }));
    } catch (error) {
      if (this.isCurrentCapture(epoch, key)) this.setData({ error: '无法打开识别结果页，请重试' });
    } finally {
      if (this.isCurrentCapture(epoch, key)) {
        this._cameraSuspended = false; this.setData({ capturing: false }); this.syncCamera();
      }
    }
  },
  async recognizePackage() {
    if (!this.data.packageReady || this.data.capturing || !this.data.available || this.data.loading || this.data.pending) return;
    const component = this.selectComponent('#scanner');
    if (!component || component.isBusy()) return;
    const epoch = ++this._captureEpoch; const key = this._contextKey;
    const slots = this.data.photoSlots;
    const preparationBatch = this.ensurePreparationBatch(component);
    this._cameraSuspended = true; this.setData({ capturing: true, error: '' }); this.syncCamera();
    try {
      await component.startRecognition({ paths: slots.map(slot => slot.path), previewFrame: slots[0].previewFrame || null,
        coverImageIndex: 1, mode: 'auto', preparationBatch: preparationBatch.token });
    } finally {
      if (this.isCurrentCapture(epoch, key)) {
        this._cameraSuspended = false; this.setData({ capturing: false }); this.syncCamera();
      }
    }
  },
  capturePhoto() {
    const camera = this._cameraContext;
    return new Promise((resolve, reject) => {
      let timer; let finished = false;
      const finish = (callback, value) => {
        if (finished) return;
        finished = true; clearTimeout(timer);
        if (this._cancelPhoto === cancel) this._cancelPhoto = null;
        callback(value);
      };
      const cancel = () => finish(reject, { errMsg: 'takePhoto:fail cancel' });
      this._cancelPhoto = cancel;
      timer = setTimeout(() => finish(reject, new Error('拍照超时，请重试或从相册选择')), 8000);
      try { camera.takePhoto({ quality: 'high', success: result => finish(resolve, result), fail: error => finish(reject, error) }); }
      catch (error) { finish(reject, error); }
    });
  },
  isCurrentCapture(epoch, key) {
    const context = currentContext();
    return !this._unloaded && epoch === this._captureEpoch && key === this._contextKey &&
      key === context.accountKey + ':' + context.babyUid;
  },
  async start(source) {
    if (!this.data.available || this.data.loading || this.data.pending || this.data.recovering || this.data.capturing) return;
    if (source === 'camera' && (!this.data.cameraReady || !this._cameraContext)) return;
    const component = this.selectComponent('#scanner');
    if (!component) { this.setData({ error: '识别界面尚未加载，请返回后重新进入' }); return; }
    if (component.isBusy()) return;
    const captureEpoch = ++this._captureEpoch;
    const key = this._contextKey;
    const layoutVersion = this._layoutVersion;
    let handedOff = false; let captured = false;
    let preparationBatch = null;
    if (!this.data.packageCapture) {
      this.invalidatePreparationBatch();
      preparationBatch = this.ensurePreparationBatch(component);
    } else if (this.data.photoSlots.some(slot => !!slot.path)) {
      if (this.data.photoSlots[this.data.activePhotoSlot].path) this.invalidatePreparationBatch();
      preparationBatch = this.ensurePreparationBatch(component);
    }
    this.setData({ capturing: true, existing: null, error: '' });
    try {
      let paths; let previewFrame = null;
      if (source === 'camera') {
        const region = await measureCaptureRegion(this);
        if (!this.isCurrentCapture(captureEpoch, key)) return;
        const photo = await this.capturePhoto();
        if (!this.isCurrentCapture(captureEpoch, key)) return;
        if (layoutVersion !== this._layoutVersion) throw new Error('画面尺寸已变化，请重新拍摄');
        // 取得照片后释放原生相机，避免相机层遮挡识别核对弹窗。
        this._cameraSuspended = true; this.syncCamera();
        const cropped = await cropCaptureImage(photo.tempImagePath, region);
        if (!this.isCurrentCapture(captureEpoch, key)) return;
        paths = await prepareRecognitionImages([cropped]);
        previewFrame = region.previewFrame;
      } else {
        this._cameraSuspended = true; this.syncCamera();
        paths = await chooseRecognitionImages({ sourceType: ['album'] });
      }
      if (!this.isCurrentCapture(captureEpoch, key)) return;
      if (this.data.packageCapture) {
        const index = this.data.activePhotoSlot;
        const slots = this.data.photoSlots.map((slot, slotIndex) => slotIndex === index ? { ...slot, path: paths[0], previewFrame } : slot);
        const next = slots.findIndex(slot => !slot.path);
        this.setData({ photoSlots: slots, activePhotoSlot: next < 0 ? index : next, packageReady: next < 0 });
        if (!preparationBatch) preparationBatch = this.ensurePreparationBatch(component);
        captured = true;
      } else {
        // 双面或单张均由模型自动判断食品类别，不再事后要求用户选择。
        handedOff = true;
        await component.startRecognition({ paths, previewFrame, coverImageIndex: 0, mode: 'auto',
          preparationBatch: preparationBatch.token });
      }
    } catch (error) {
      if (this.isCurrentCapture(captureEpoch, key) && !/cancel/i.test(error.errMsg || error.message || '')) {
        const message = error.message || (source === 'camera' ? '拍照失败，请重试或从相册选择' : '无法选择图片，请重试');
        this.setData({ error: message });
      }
    } finally {
      if (!handedOff && !captured) this.invalidatePreparationBatch(preparationBatch);
      if (this.isCurrentCapture(captureEpoch, key)) {
        this._cameraSuspended = false;
        this.setData({ capturing: false, packageReady: this.data.packageCapture && this.data.photoSlots.every(slot => !!slot.path) });
        this.syncCamera();
      }
    }
  },
  onSaved(event) {
    if (event.detail.babyUid !== this.data.babyUid) return;
    this.continueScan();
    wx.showToast({ title: '添加成功', icon: 'success' });
  },
  onExisting(event) {
    if (event.detail.babyUid && event.detail.babyUid !== this.data.babyUid) return;
    this.setData({ existing: event.detail });
    this.syncCamera();
  },
  continueScan() {
    this.resetPhotoSlots();
    this.setData({ existing: null, error: '', pending: pendingConfirmation(this.data.babyUid) });
    this.syncCamera();
  },
  async recover() {
    const pending = this.data.pending;
    if (!pending || this.data.recovering) return;
    const key = this._contextKey; const request = this._recoveryRequest = {};
    // 同一宝宝前后台切换继续等待；切换上下文后旧恢复任务失效。
    const active = () => this._recoveryRequest === request && this.isCurrent(this._epoch, key);
    this.setData({ recovering: true });
    try {
      const result = await recoverConfirmation(pending);
      if (result.state === 'saved') invalidateSearchForBaby(pending.babyUid, { ...result.savedResult, accountKey: key.split(':')[0] });
      if (!active()) return;
      if (result.state === 'saved') this.onSaved({ detail: { babyUid: pending.babyUid } });
      else if (['failed', 'not_submitted'].includes(result.state)) this.setData({ pending: null, error: '上次资料未保存，可以重新识别' });
      else this.setData({ error: result.state === 'processing' ? '仍在保存，请稍后恢复状态' : '暂不能确认保存结果，请稍后恢复，避免重复添加' });
    } catch (error) { if (active()) this.setData({ error: error.message }); }
    finally {
      if (this._recoveryRequest === request) {
        this._recoveryRequest = null;
        if (!this._unloaded) { this.setData({ recovering: false }); this.syncCamera(); }
      }
    }
  },
  openManual() {
    if (!this.data.reportCapture) { wx.navigateTo({ url: '/pkg-milk/food-management/index' }); return; }
    this.chooseReportType().then(type => {
      if (type && !this._unloaded) wx.navigateTo({ url: '/pkg-report/add-report/index?mode=add&type=' + encodeURIComponent(type) });
    });
  },
  openLibrary() {
    if (!this.isCurrent(this._epoch, this._contextKey)) { wx.showToast({ title: '宝宝已切换，请重新打开资料', icon: 'none' }); return; }
    const value = this.data.existing || {};
    const powder = value.targetType === 'powder' || value.mode === 'powder_label' || value.powderId;
    const id = value.itemId || value.powderId || value.foodId || value.targetId || '';
    wx.navigateTo({ url: (powder ? '/pkg-milk/powder-management/index' : '/pkg-milk/food-management/index') + '?searchId=' + encodeURIComponent(id) + '&searchScope=mine&searchBabyUid=' + encodeURIComponent(this.data.babyUid) });
  },
  returnToSearch() {
    if (this.data.fromSearch) wx.navigateBack();
    else wx.navigateTo({ url: '/pkg-milk/search/index' });
  }
});
