<?php
/**
 * Plugin Name:       Sketchor View
 * Plugin URI:        https://sketchor.sergioalexo.com/embed
 * Description:       Shows CAD files (glTF, GLB, STL, OBJ, PLY, 3MF, DXF, SVG, EPS, AI, PDF) with the [sketchor] shortcode.
 * Version:           1.0.0
 * Requires at least: 5.0
 * Requires PHP:      7.0
 * Author:            Sergio Alexo
 * License:           MIT
 *
 * [sketchor src="/wp-content/uploads/bracket.glb" theme="light" height="480"]
 * [sketchor src="https://example.com/plate.dxf" iframe]
 *
 * See README.md beside this file.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const SKETCHOR_VIEW_SITE = 'https://sketchor.sergioalexo.com';

/**
 * The attributes passed on to <sketchor-view>, and what each may hold: 'url', 'flag', 'name' (a theme id),
 * 'text', or the pattern the whole value must match. Anyone who can write a post can write a shortcode, so a
 * value that does not fit is dropped, not merely escaped.
 */
function sketchor_view_attributes() {
	return array(
		'motion'      => '/^(turntable|float|draw|none)$/',
		'controls'    => '/^(minimal|none)$/',
		'logo'        => '/^(on|off)$/',
		'up'          => '/^(auto|y|z)$/',
		'loading'     => '/^(lazy|eager)$/',
		'autoplay'    => 'flag',
		'background'  => '/^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|(rgb|hsl)a?\([0-9.,%\/ ]{5,40}\))$/',
		'format'      => '/^[a-z0-9]{1,8}$/',
		'max-size'    => '/^[0-9]{1,4}$/',
		'label'       => 'text',
		'theme'       => 'name',
		'fit-padding' => '/^[0-9]*\.?[0-9]+%?$/',
		'layers'      => 'text',
		'layout'      => 'text',
		'full-url'    => 'name',
	);
}

/** An http(s) address, made absolute against this site, or '' when it is anything else (javascript:, data:, ...). */
function sketchor_view_url( $value ) {
	$value = trim( $value );
	if ( '' !== $value && '/' === $value[0] && '//' !== substr( $value, 0, 2 ) ) {
		$parts = wp_parse_url( home_url() );
		$value = $parts['scheme'] . '://' . $parts['host'] . ( isset( $parts['port'] ) ? ':' . $parts['port'] : '' ) . $value;
	}
	$url = esc_url_raw( $value, array( 'http', 'https' ) );
	return preg_match( '#^https?://#i', $url ) ? $url : '';
}

/** The checked value of one attribute, or null to leave it out. */
function sketchor_view_value( $rule, $value ) {
	$value = trim( (string) $value );
	if ( 'flag' === $rule ) {
		return in_array( strtolower( $value ), array( '0', 'no', 'off', 'false' ), true ) ? null : '1';
	}
	if ( '' === $value ) {
		return null;
	}
	if ( 'text' === $rule ) {
		$value = sanitize_text_field( $value );
		return '' === $value ? null : $value;
	}
	if ( 'name' === $rule ) {
		if ( preg_match( '/^[a-z0-9][a-z0-9-]{0,40}$/i', $value ) ) {
			return strtolower( $value );
		}
		$value = sketchor_view_url( $value );
		return '' === $value ? null : $value;
	}
	return preg_match( $rule, $value ) ? $value : null;
}

/** A CSS length out of 480, "480px", "80%" or "60vh"; '' for anything else. */
function sketchor_view_length( $value ) {
	if ( ! preg_match( '/^([0-9]{1,4}(?:\.[0-9]{1,2})?)(px|%|vw|vh|em|rem)?$/', trim( (string) $value ), $m ) ) {
		return '';
	}
	return $m[1] . ( isset( $m[2] ) ? $m[2] : 'px' );
}

function sketchor_view_shortcode( $atts ) {
	$given = array();
	foreach ( (array) $atts as $key => $value ) {
		// A bare word, as in [sketchor autoplay], arrives under a number.
		if ( is_int( $key ) ) {
			$given[ strtolower( $value ) ] = '1';
		} else {
			$given[ $key ] = $value;
		}
	}
	$src = sketchor_view_url( isset( $given['src'] ) ? $given['src'] : '' );
	if ( '' === $src ) {
		return current_user_can( 'edit_posts' ) ? '<p>' . esc_html( '[sketchor]: src must be the address of a file, starting with http(s):// or /.' ) . '</p>' : '';
	}

	$pass = array( 'src' => $src );
	foreach ( sketchor_view_attributes() as $name => $rule ) {
		$value = isset( $given[ $name ] ) ? sketchor_view_value( $rule, $given[ $name ] ) : null;
		if ( null !== $value ) {
			$pass[ $name ] = $value;
		}
	}
	$label = isset( $pass['label'] ) ? $pass['label'] : wp_basename( (string) wp_parse_url( $src, PHP_URL_PATH ) );

	$width  = sketchor_view_length( isset( $given['width'] ) ? $given['width'] : '' );
	$height = sketchor_view_length( isset( $given['height'] ) ? $given['height'] : '' );
	$style  = 'display:block;width:' . ( $width ? $width : '100%' ) . ';max-width:100%;' . ( $height ? 'height:' . $height . ';' : 'aspect-ratio:4/3;' );

	if ( isset( $given['iframe'] ) ) {
		$url = SKETCHOR_VIEW_SITE . '/embed?' . http_build_query( $pass, '', '&', PHP_QUERY_RFC3986 );
		return '<iframe src="' . esc_url( $url ) . '" title="' . esc_attr( $label ) . '" style="' . esc_attr( $style . 'border:0;border-radius:12px;' ) . '" loading="lazy" allow="fullscreen" allowfullscreen></iframe>';
	}

	wp_enqueue_script( 'sketchor-view' );
	$html = '<sketchor-view';
	foreach ( $pass as $name => $value ) {
		$html .= ' ' . $name . '="' . ( 'src' === $name ? esc_url( $value ) : esc_attr( $value ) ) . '"';
	}
	// The link shows where the script does not run: feeds, e-mails, script blockers.
	return $html . ' style="' . esc_attr( $style ) . '"><a href="' . esc_url( $src ) . '">' . esc_html( $label ) . '</a></sketchor-view>';
}

add_action(
	'init',
	function () {
		// Filter this to serve the script from your own site (copy the embed's dist folder), or to pin a version.
		$script = apply_filters( 'sketchor_view_script_url', SKETCHOR_VIEW_SITE . '/embed/sketchor-embed.js' );
		wp_register_script( 'sketchor-view', $script, array(), null, true );
		add_shortcode( 'sketchor', 'sketchor_view_shortcode' );
	}
);

// The embed is an ES module; WordPress prints a classic script tag.
add_filter(
	'script_loader_tag',
	function ( $tag, $handle, $src ) {
		// phpcs:ignore WordPress.WP.EnqueuedResources.NonEnqueuedScript
		return 'sketchor-view' === $handle ? '<script type="module" src="' . esc_url( $src ) . '"></script>' . "\n" : $tag;
	},
	10,
	3
);
