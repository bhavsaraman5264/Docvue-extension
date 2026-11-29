import { h, replaceChildren } from '../../core/dom';
import { t } from '../../core/i18n';
import { button, iconButton, note } from '../../ui/components';

/**
 * Camera capture for Scan to PDF. Each photo is a page. Uses the laptop or USB camera; on
 * computers without one the tool still accepts photos from disk.
 */
export class CameraPanel {
  readonly element: HTMLElement;
  private stream: MediaStream | null = null;
  private readonly video: HTMLVideoElement;
  private readonly body: HTMLElement;
  private facing: 'environment' | 'user' = 'environment';

  constructor(private readonly onCapture: (blob: Blob) => void) {
    this.video = h('video', { class: 'camera-video', autoplay: true, muted: true, playsInline: true });
    this.body = h('div', { class: 'camera-body' });
    this.element = h('div', { class: 'camera card' }, this.body);
    this.showStart();
  }

  private showStart(): void {
    replaceChildren(this.body, button(t('tool_camera_start'), () => void this.start(), { icon: 'camera', kind: 'tonal' }));
  }

  private async start(): Promise<void> {
    this.stop();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.facing, width: { ideal: 2560 }, height: { ideal: 1920 } },
        audio: false,
      });
    } catch (error) {
      const name = (error as DOMException)?.name;
      replaceChildren(
        this.body,
        note(t(name === 'NotFoundError' || name === 'OverconstrainedError' ? 'tool_camera_none' : 'tool_camera_denied'), 'warn'),
        button(t('action_retry'), () => void this.start(), { kind: 'text', icon: 'refresh' }),
      );
      return;
    }
    this.video.srcObject = this.stream;
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const cameras = devices.filter((device) => device.kind === 'videoinput').length;
    replaceChildren(
      this.body,
      this.video,
      h(
        'div',
        { class: 'camera-actions' },
        cameras > 1
          ? iconButton('refresh', 'Switch camera', () => {
              this.facing = this.facing === 'environment' ? 'user' : 'environment';
              void this.start();
            })
          : h('span'),
        h('button', { class: 'shutter', type: 'button', title: t('tool_camera_capture'), attrs: { 'aria-label': t('tool_camera_capture') }, on: { click: () => void this.capture() } }),
        iconButton('close', t('action_close'), () => {
          this.stop();
          this.showStart();
        }),
      ),
    );
  }

  private async capture(): Promise<void> {
    const width = this.video.videoWidth;
    const height = this.video.videoHeight;
    if (!width || !height) return;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.drawImage(this.video, 0, 0, width, height);
    this.element.classList.add('flash');
    setTimeout(() => this.element.classList.remove('flash'), 150);
    canvas.toBlob((blob) => blob && this.onCapture(blob), 'image/jpeg', 0.92);
  }

  stop(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}
