import SvgImage, { type Icon } from '../ui/SvgImage';
import { type Optional, ToolBoxElement } from './ToolBoxElement';

export class ToolBoxButton extends ToolBoxElement<HTMLButtonElement> {
    private readonly btn: HTMLButtonElement;
    constructor(title: string, icon: Icon, optional?: Optional) {
        super(title, optional);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.classList.add('control-button');
        btn.title = title;
        btn.setAttribute('aria-label', title);
        btn.appendChild(SvgImage.create(icon));
        this.btn = btn;
    }

    public getElement(): HTMLButtonElement {
        return this.btn;
    }
    public getAllElements(): HTMLElement[] {
        return [this.btn];
    }
}
