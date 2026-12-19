export default {
  onShow() { this.foreground = true },
  onHide() {
    this.foreground = false
    if (this.callSession) this.callSession.stop()
  },
  onError() {
    if (this.callSession) this.callSession.stop()
  }
}
