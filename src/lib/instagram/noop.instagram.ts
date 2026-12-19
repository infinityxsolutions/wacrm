import { InstagramNotConfiguredError, type InstagramApi } from './instagram.types'

/** Used when the Instagram app id/secret are not set: every call fails clearly, nothing is sent. */
export class NoopInstagram implements InstagramApi {
  readonly enabled = false
  authorizeUrl(): never {
    throw new InstagramNotConfiguredError()
  }
  async exchangeCode(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async refreshToken(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async getProfile(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async subscribeWebhooks(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async sendDm(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async replyToComment(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async setIceBreakers(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async getUsername(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async getFollowStatus(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
  async listMedia(): Promise<never> {
    throw new InstagramNotConfiguredError()
  }
}
