// Fixture native core for the "after upgrade" side of a surface diff.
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
  getQRCodePictureV2() {}
  getLoginList() {}
  getMsfStatus() {}
  addKernelLoginListener() {}
}

class NodeIKernelMsgService {
  static get() {
    return new NodeIKernelMsgService()
  }

  sendMsg() {}
  sendMsgV2() {}
  recallMsg() {}
  addKernelMsgListenerV2() {}
}

module.exports = {
  NodeIQQNTWrapperEngine,
  NodeIKernelLoginService,
  NodeIKernelMsgService,
}
