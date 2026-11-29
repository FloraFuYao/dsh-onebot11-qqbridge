// Fixture native core: simulates a wrapper.node surface for tests.
class NodeIQQNTWrapperEngine {
  static get() {
    return new NodeIQQNTWrapperEngine()
  }

  initWithDeskTopConfig() {}
  destroy() {}
}

class NodeIKernelLoginService {
  static get() {
    return new NodeIKernelLoginService()
  }

  initConfig() {}
  connect() {}
  getQRCodePicture() {}
  getLoginList() {}
  getMsfStatus() {}
  addKernelLoginListener() {}
}

class NodeIKernelMsgService {
  static get() {
    return new NodeIKernelMsgService()
  }

  sendMsg() {}
  recallMsg() {}
  addKernelMsgListener() {}
  getMsgs() {}
}

module.exports = {
  NodeIQQNTWrapperEngine,
  NodeIKernelLoginService,
  NodeIKernelMsgService,
}
