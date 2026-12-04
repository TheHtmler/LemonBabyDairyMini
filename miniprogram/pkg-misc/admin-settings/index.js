const { ADMIN_MENUS } = require('../../config/developer');
const { callAdminManager, fetchAdminAccess } = require('../../utils/adminAccess');

Page({
  data: {
    loading: true,
    hasAccess: false,
    error: '',
    admins: [],
    editor: null,
    saving: false,
    editorError: ''
  },

  onShow() {
    this.loadAdmins();
  },

  onUnload() {
    this._unloaded = true;
    this._loadRequest = null;
  },

  async loadAdmins() {
    const request = fetchAdminAccess();
    this._loadRequest = request;
    this.setData({ loading: true, error: '', hasAccess: false });
    try {
      const access = await request;
      if (this._loadRequest !== request) return;
      if (!access?.isSuperAdmin) {
        this.setData({ loading: false, admins: [], editor: null });
        return;
      }

      const { admins } = await callAdminManager('listAdmins');
      if (this._loadRequest !== request) return;
      this.setData({
        loading: false,
        hasAccess: true,
        admins: admins.map(admin => ({
          ...admin,
          permissionNames: ADMIN_MENUS.filter(menu => admin.permissions.includes(menu.id)).map(menu => menu.name)
        }))
      });
    } catch (error) {
      if (this._loadRequest !== request) return;
      this.setData({
        loading: false,
        admins: [],
        error: error.code === 'NO_PERMISSION' ? '' : error.message || '管理员列表加载失败，请重试',
        ...(error.code === 'NO_PERMISSION' ? { editor: null, editorError: '' } : {})
      });
    }
  },

  addAdmin() {
    this.openEditor(null);
  },

  editAdmin(e) {
    const admin = this.data.admins.find(item => item.openid === e.currentTarget.dataset.openid);
    if (admin) this.openEditor(admin);
  },

  openEditor(admin) {
    if (!this.data.hasAccess || this.data.saving) return;
    this.setData({
      editorError: '',
      editor: {
        editing: Boolean(admin),
        openid: admin?.openid || '',
        remark: admin?.remark || '',
        permissions: ADMIN_MENUS.map(({ id, name }) => ({
          id, name, checked: admin?.permissions.includes(id) || false
        }))
      }
    });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  closeEditor() {
    if (!this.data.saving) this.setData({ editor: null, editorError: '' });
  },

  onOpenidInput(e) {
    if (!this.data.editor || this.data.editor.editing || this.data.saving) return;
    this.setData({ 'editor.openid': e.detail.value, editorError: '' });
  },

  onRemarkInput(e) {
    if (!this.data.editor || this.data.saving) return;
    this.setData({ 'editor.remark': e.detail.value, editorError: '' });
  },

  onPermissionsChange(e) {
    if (!this.data.editor || this.data.saving) return;
    const selected = new Set(e.detail.value);
    this.setData({
      'editor.permissions': this.data.editor.permissions.map(permission => ({
        ...permission,
        checked: selected.has(permission.id)
      }))
    });
  },

  async saveAdmin() {
    const { editor, hasAccess, saving } = this.data;
    if (!hasAccess || !editor || saving) return;
    const openid = editor.openid.trim();
    if (!openid) {
      this.setData({ editorError: '请输入管理员的 OpenID' });
      return;
    }

    this.setData({ saving: true, editorError: '' });
    try {
      await callAdminManager('saveAdmin', {
        openid,
        remark: editor.remark,
        permissions: editor.permissions.filter(permission => permission.checked).map(permission => permission.id),
        createOnly: !editor.editing
      });
      if (this._unloaded) return;
      this.setData({ editor: null });
      wx.showToast({ title: '已保存', icon: 'success' });
      await this.loadAdmins();
    } catch (error) {
      if (this._unloaded) return;
      if (error.code === 'NO_PERMISSION' || error.code === 'NOT_FOUND') {
        this.setData({ editor: null });
        wx.showToast({ title: error.message, icon: 'none' });
        await this.loadAdmins();
      } else {
        this.setData({ editorError: error.message || '保存失败，请重试' });
        if (error.code === 'ALREADY_EXISTS') await this.loadAdmins();
      }
    } finally {
      if (!this._unloaded) this.setData({ saving: false });
    }
  },

  async removeAdmin(e) {
    const openid = e.currentTarget.dataset.openid;
    if (!this.data.hasAccess || this.data.saving || !this.data.admins.some(admin => admin.openid === openid)) return;

    this.setData({ saving: true });
    try {
      const { confirm } = await wx.showModal({
        title: '移除管理员',
        content: `将撤销 ${openid} 的全部管理权限。`,
        confirmText: '确认移除',
        confirmColor: '#aa3120'
      });
      if (!confirm || this._unloaded) return;

      await callAdminManager('removeAdmin', { openid });
      if (this._unloaded) return;
      if (this.data.editor?.editing && this.data.editor.openid === openid) {
        this.setData({ editor: null, editorError: '' });
      }
      wx.showToast({ title: '已移除', icon: 'success' });
      await this.loadAdmins();
    } catch (error) {
      if (this._unloaded) return;
      if (error.code === 'NO_PERMISSION') {
        await this.loadAdmins();
        if (this._unloaded) return;
      }
      wx.showModal({ title: '移除失败', content: error.message || '请重试', showCancel: false });
    } finally {
      if (!this._unloaded) this.setData({ saving: false });
    }
  }
});
