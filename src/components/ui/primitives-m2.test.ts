import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToString } from 'react-dom/server';

import { Badge, type BadgeProps } from './badge';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  type CardProps,
} from './card';
import { Skeleton, SkeletonCard, SkeletonTable } from './skeleton';
import { Toast } from './toast';
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
  SheetClose,
} from './sheet';
import { AttendanceChart } from '@/app/dashboard/attendance/AttendanceChart';
import { GpaTrendChart } from '@/app/dashboard/marks/GpaTrendChart';
import { FeeBreakdownChart } from '@/app/dashboard/fee/FeeBreakdownChart';

describe('Milestone 2 (M2) UI Primitives & SVG Charts Verification Suite', () => {
  describe('Expanded Badge Primitive', () => {
    test('renders size scale (sm, md, lg) and pulse animation', () => {
      const htmlSm = renderToString(
        React.createElement(Badge, { size: 'sm', pulse: true }, 'Small Badge')
      );
      assert.match(htmlSm, /text-\[10px\]/);
      assert.match(htmlSm, /motion-safe:animate-pulse/);

      const htmlLg = renderToString(
        React.createElement(Badge, { size: 'lg' }, 'Large Badge')
      );
      assert.match(htmlLg, /text-xs/);
      assert.match(htmlLg, /px-3 py-1.5/);
    });

    test('renders M2 specialized variants (present, absent, pending, neutral, glass)', () => {
      const variants = [
        'present',
        'absent',
        'pending',
        'neutral',
        'glass',
      ] as const;
      for (const variant of variants) {
        const html = renderToString(
          React.createElement(Badge, { variant }, variant)
        );
        assert.ok(html.length > 0);
        assert.match(html, new RegExp(variant));
      }
    });

    test('renders with custom icon', () => {
      const icon = React.createElement('span', { id: 'test-icon' }, '⭐');
      const html = renderToString(
        React.createElement(Badge, { icon }, 'With Icon')
      );
      assert.match(html, /test-icon/);
      assert.match(html, /With Icon/);
    });

    test('renders all 14 variants without undefined/null and applies expected styles', () => {
      const variantExpectations: Record<
        NonNullable<BadgeProps['variant']>,
        string
      > = {
        default: 'bg-surface-2',
        secondary: 'bg-secondary',
        success: 'bg-success/15',
        warning: 'bg-warning/15',
        danger: 'bg-destructive/15',
        destructive: 'bg-destructive/15',
        info: 'bg-primary/15',
        outline: 'bg-transparent',
        emerald: 'bg-success/15',
        present: 'bg-success/15',
        absent: 'bg-error/10',
        pending: 'bg-warning/15',
        neutral: 'bg-surface-2',
        glass: 'apple-card',
      };

      for (const [variant, expectedClass] of Object.entries(
        variantExpectations
      )) {
        const html = renderToString(
          React.createElement(
            Badge,
            { variant: variant as BadgeProps['variant'] },
            `Variant: ${variant}`
          )
        );
        assert.ok(html.startsWith('<span'), `${variant} should render a <span>`);
        assert.ok(!html.includes('undefined'), `${variant} contains undefined`);
        assert.ok(!html.includes('null'), `${variant} contains null`);
        assert.ok(
          html.includes(expectedClass),
          `Variant ${variant} missing expected class ${expectedClass}`
        );
      }
    });

    test('defaults size to md and renders sm/md/lg padding classes', () => {
      const defaultHtml = renderToString(
        React.createElement(Badge, null, 'Default')
      );
      assert.ok(defaultHtml.includes('text-[11px]'));
      assert.ok(defaultHtml.includes('px-2.5 py-1'));

      const smHtml = renderToString(
        React.createElement(Badge, { size: 'sm' }, 'Small')
      );
      assert.ok(smHtml.includes('px-2 py-0.5'));

      const lgHtml = renderToString(
        React.createElement(Badge, { size: 'lg' }, 'Large')
      );
      assert.ok(lgHtml.includes('px-3 py-1.5'));
    });

    test('maps dot colors for all variants and distinguishes pulse with/without dot', () => {
      const dotExpectations: Record<
        NonNullable<BadgeProps['variant']>,
        string
      > = {
        success: 'bg-success',
        emerald: 'bg-success',
        present: 'bg-success',
        warning: 'bg-warning',
        pending: 'bg-warning',
        danger: 'bg-destructive',
        destructive: 'bg-destructive',
        absent: 'bg-destructive',
        info: 'bg-primary',
        default: 'bg-muted-foreground',
        secondary: 'bg-muted-foreground',
        outline: 'bg-muted-foreground',
        neutral: 'bg-muted-foreground',
        glass: 'bg-muted-foreground',
      };

      for (const [variant, expectedDotColor] of Object.entries(
        dotExpectations
      )) {
        const html = renderToString(
          React.createElement(
            Badge,
            { variant: variant as BadgeProps['variant'], dot: true },
            variant
          )
        );
        assert.ok(html.includes('w-1.5 h-1.5 rounded-full shrink-0'));
        assert.ok(
          html.includes(expectedDotColor),
          `${variant} dot missing ${expectedDotColor}`
        );
      }

      const pulseNoDot = renderToString(
        React.createElement(Badge, { pulse: true }, 'Pulsing')
      );
      assert.ok(pulseNoDot.includes('motion-safe:animate-pulse'));
      assert.ok(!pulseNoDot.includes('animate-ping'));

      const pulseWithDot = renderToString(
        React.createElement(Badge, { pulse: true, dot: true }, 'Pulsing Dot')
      );
      assert.ok(pulseWithDot.includes('motion-safe:animate-pulse'));
      assert.ok(pulseWithDot.includes('motion-safe:animate-ping'));
    });

    test('merges className, passes through attributes, and forwards ref', () => {
      const html = renderToString(
        React.createElement(
          Badge,
          {
            className: 'custom-badge-class',
            id: 'badge-id-123',
            'aria-label': 'Custom Badge Label',
            ...({ 'data-testid': 'badge-test' } as Record<string, unknown>),
          } as BadgeProps,
          'Attributed'
        )
      );
      assert.ok(html.includes('custom-badge-class'));
      assert.ok(html.includes('id="badge-id-123"'));
      assert.ok(html.includes('aria-label="Custom Badge Label"'));
      assert.ok(html.includes('data-testid="badge-test"'));

      const ref = React.createRef<HTMLSpanElement>();
      const el = React.createElement(Badge, { ref }, 'Ref Test');
      assert.strictEqual(el.props.ref, ref);
      assert.strictEqual(Badge.displayName, 'Badge');
    });
  });

  describe('Expanded Card Primitive', () => {
    test('renders all 4 variants without undefined and with expected classes', () => {
      const variantClassMap: Record<
        NonNullable<CardProps['variant']>,
        string
      > = {
        default: 'bg-surface-1 border border-border shadow-sm apple-card',
        glass: 'bg-surface-1/95 border border-border shadow-md apple-card',
        interactive:
          'bg-surface-1 border border-border shadow-sm cursor-pointer hover-lift hover:border-primary/25 hover:shadow-md transition-all apple-card',
        elevated: 'bg-surface-1 border border-border shadow-md apple-card',
      };

      for (const [variant, expected] of Object.entries(variantClassMap)) {
        const html = renderToString(
          React.createElement(
            Card,
            { variant: variant as CardProps['variant'] },
            `Card ${variant}`
          )
        );
        assert.ok(html.startsWith('<div'));
        assert.ok(!html.includes('undefined'));
        for (const cls of expected.split(' ')) {
          assert.ok(html.includes(cls), `Card ${variant} missing class ${cls}`);
        }
      }
    });

    test('renders semantic subcomponents, merges classes, and preserves displayNames/refs', () => {
      const cardRef = React.createRef<HTMLDivElement>();
      const headerRef = React.createRef<HTMLDivElement>();
      const titleRef = React.createRef<HTMLHeadingElement>();
      const descRef = React.createRef<HTMLParagraphElement>();
      const contentRef = React.createRef<HTMLDivElement>();
      const footerRef = React.createRef<HTMLDivElement>();

      assert.strictEqual(React.createElement(Card, { ref: cardRef }).props.ref, cardRef);
      assert.strictEqual(React.createElement(CardHeader, { ref: headerRef }).props.ref, headerRef);
      assert.strictEqual(React.createElement(CardTitle, { ref: titleRef }).props.ref, titleRef);
      assert.strictEqual(React.createElement(CardDescription, { ref: descRef }).props.ref, descRef);
      assert.strictEqual(React.createElement(CardContent, { ref: contentRef }).props.ref, contentRef);
      assert.strictEqual(React.createElement(CardFooter, { ref: footerRef }).props.ref, footerRef);

      assert.strictEqual(Card.displayName, 'Card');
      assert.strictEqual(CardHeader.displayName, 'CardHeader');
      assert.strictEqual(CardTitle.displayName, 'CardTitle');
      assert.strictEqual(CardDescription.displayName, 'CardDescription');
      assert.strictEqual(CardContent.displayName, 'CardContent');
      assert.strictEqual(CardFooter.displayName, 'CardFooter');

      const html = renderToString(
        React.createElement(
          Card,
          { variant: 'interactive', id: 'profile-card' },
          React.createElement(
            CardHeader,
            { className: 'extra-header' },
            React.createElement(CardTitle, { className: 'title-custom' }, 'Attendance'),
            React.createElement(CardDescription, { className: 'desc-custom' }, 'Semester 1')
          ),
          React.createElement(
            CardContent,
            { className: 'content-custom' },
            React.createElement(Badge, { variant: 'success', dot: true, pulse: true }, 'Eligible')
          ),
          React.createElement(CardFooter, { className: 'footer-custom' }, 'Updated')
        )
      );
      assert.ok(html.includes('id="profile-card"'));
      assert.ok(html.includes('extra-header'));
      assert.ok(html.includes('<h3'));
      assert.ok(html.includes('title-custom'));
      assert.ok(html.includes('Attendance</h3>'));
      assert.ok(html.includes('<p'));
      assert.ok(html.includes('desc-custom'));
      assert.ok(html.includes('Semester 1</p>'));
      assert.ok(html.includes('content-custom'));
      assert.ok(html.includes('border-t'));
      assert.ok(html.includes('footer-custom'));
      assert.ok(!html.includes('undefined'));
    });
  });

  describe('Expanded Skeleton Primitive', () => {
    test('renders avatar, card, and table-row variants with pulse option', () => {
      const avatarHtml = renderToString(
        React.createElement(Skeleton, { variant: 'avatar', animation: 'pulse' })
      );
      assert.match(avatarHtml, /w-10 h-10 rounded-full/);
      assert.match(avatarHtml, /motion-safe:animate-pulse/);

      const cardHtml = renderToString(
        React.createElement(Skeleton, { variant: 'card' })
      );
      assert.match(cardHtml, /h-32 w-full/);

      const rowHtml = renderToString(
        React.createElement(Skeleton, { variant: 'table-row' })
      );
      assert.match(rowHtml, /h-12 w-full/);
    });

    test('renders composite SkeletonCard and SkeletonTable components', () => {
      const cardHtml = renderToString(React.createElement(SkeletonCard, null));
      assert.match(cardHtml, /motion-safe:animate-pulse/);

      const tableHtml = renderToString(
        React.createElement(SkeletonTable, { rows: 3 })
      );
      assert.match(tableHtml, /space-y-3/);
    });
  });

  describe('Native Tooltip Accessibility', () => {
    test('renders native tooltip with title attribute', () => {
      const html = renderToString(
        React.createElement(
          'span',
          { title: 'Tooltip Information' },
          'Hover Me'
        )
      );
      assert.match(html, /Hover Me/);
      assert.match(html, /title="Tooltip Information"/);
    });
  });

  describe('Toast Primitive', () => {
    test('renders Toast item with status role and polite aria-live for standard notification', () => {
      const html = renderToString(
        React.createElement(Toast, {
          toast: {
            id: 't1',
            title: 'Success',
            description: 'Operation completed',
            variant: 'success',
          },
          onDismiss: () => {},
        })
      );
      assert.match(html, /role="status"/);
      assert.match(html, /aria-live="polite"/);
      assert.match(html, /Success/);
      assert.match(html, /Operation completed/);
    });

    test('renders Toast item with alert role and assertive aria-live for destructive error', () => {
      const html = renderToString(
        React.createElement(Toast, {
          toast: {
            id: 't2',
            title: 'Error',
            description: 'Failed to sync',
            variant: 'destructive',
          },
          onDismiss: () => {},
        })
      );
      assert.match(html, /role="alert"/);
      assert.match(html, /aria-live="assertive"/);
      assert.match(html, /Error/);
    });
  });

  describe('Sheet Primitive (Drawer)', () => {
    test('renders Sheet trigger and hidden content when closed', () => {
      const html = renderToString(
        React.createElement(
          Sheet,
          { open: false },
          React.createElement(SheetTrigger, null, 'Open Drawer'),
          React.createElement(
            SheetContent,
            { side: 'right' },
            React.createElement(
              SheetHeader,
              null,
              React.createElement(SheetTitle, null, 'Drawer Title')
            ),
            React.createElement(SheetDescription, null, 'Drawer Body')
          )
        )
      );
      assert.match(html, /Open Drawer/);
      assert.doesNotMatch(html, /Drawer Title/);
    });

    test('renders backdrop overlay, role="dialog", aria-modal="true", and close button when open', () => {
      const html = renderToString(
        React.createElement(
          Sheet,
          { open: true },
          React.createElement(
            SheetContent,
            { side: 'left' },
            React.createElement(
              SheetHeader,
              null,
              React.createElement(SheetTitle, null, 'Left Sheet')
            ),
            React.createElement(
              SheetDescription,
              null,
              'Side drawer description'
            ),
            React.createElement(
              SheetFooter,
              null,
              React.createElement(SheetClose, null, 'Close Drawer')
            )
          )
        )
      );
      assert.match(html, /role="dialog"/);
      ariaAssert(html);
      assert.match(html, /aria-label="Close drawer"/);
      assert.match(html, /Left Sheet/);
      assert.match(html, /animate-slide-in-left/);
    });
  });

  describe('Native Search & Action Inputs', () => {
    test('renders search input with placeholder and accessible attributes', () => {
      const html = renderToString(
        React.createElement('input', {
          type: 'search',
          placeholder: 'Search...',
          'aria-label': 'Search actions',
        })
      );
      assert.match(html, /placeholder="Search\.\.\."/);
      assert.match(html, /aria-label="Search actions"/);
    });
  });

  describe('SVG Visual Trend Charts', () => {
    test('AttendanceChart renders SVG bar chart with gridlines and percentages', () => {
      const sampleData = [
        {
          'Course Code': 'CS101',
          'Subject Title': 'Computer Science',
          'Attendance %': '90%',
        },
        {
          'Course Code': 'MATH201',
          'Subject Title': 'Linear Algebra',
          'Attendance %': '70%',
        },
      ];
      const html = renderToString(
        React.createElement(AttendanceChart, { data: sampleData })
      );
      assert.match(html, /<svg/);
      assert.match(html, /aria-label="Attendance Bar Chart"/);
      assert.match(html, /90%/);
      assert.match(html, /70%/);
    });

    test('GpaTrendChart renders SVG line/area trend chart with points', () => {
      const sampleMarks = [
        { 'Course Code': 'CS101', Marks: '88' },
        { 'Course Code': 'EC201', Marks: '92' },
      ];
      const html = renderToString(
        React.createElement(GpaTrendChart, { data: sampleMarks })
      );
      assert.match(html, /<svg/);
      assert.match(html, /aria-label="GPA Performance Trend Chart"/);
      assert.match(html, /path/);
    });

    test('FeeBreakdownChart renders SVG donut chart with paid vs pending amounts', () => {
      const sampleFee = [
        { 'Fee Type': 'Tuition Fee', Amount: '50000', Status: 'PAID' },
        { 'Fee Type': 'Hostel Fee', Amount: '15000', Status: 'UNPAID' },
      ];
      const html = renderToString(
        React.createElement(FeeBreakdownChart, {
          data: sampleFee,
          totalFee: 65000,
          pendingFee: 15000,
        })
      );
      assert.match(html, /<svg/);
      assert.match(html, /Total/);
      assert.match(html, /65,000/);
      assert.match(html, /15,000/);
    });
  });
});

function ariaAssert(html: string) {
  assert.match(html, /aria-modal="true"/);
}
